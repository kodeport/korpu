package az.korpu.app

import android.content.Context
import android.content.Intent
import android.hardware.display.DisplayManager
import android.media.projection.MediaProjection
import android.os.Build
import android.util.DisplayMetrics
import android.util.Log
import android.view.Display
import org.json.JSONArray
import org.json.JSONObject
import org.webrtc.DataChannel
import org.webrtc.DefaultVideoDecoderFactory
import org.webrtc.DefaultVideoEncoderFactory
import org.webrtc.EglBase
import org.webrtc.IceCandidate
import org.webrtc.MediaConstraints
import org.webrtc.MediaStream
import org.webrtc.MediaStreamTrack
import org.webrtc.PeerConnection
import org.webrtc.PeerConnectionFactory
import org.webrtc.RtpParameters
import org.webrtc.RtpReceiver
import org.webrtc.RtpSender
import org.webrtc.RtpTransceiver
import org.webrtc.ScreenCapturerAndroid
import org.webrtc.SdpObserver
import org.webrtc.SessionDescription
import org.webrtc.SurfaceTextureHelper
import org.webrtc.VideoSource
import org.webrtc.VideoTrack
import java.nio.ByteBuffer
import java.util.concurrent.ScheduledFuture
import kotlin.math.max
import kotlin.math.min

/**
 * The phone as a host: one screen-capture track, served to any number of viewers that know the code and
 * password. Mirrors src/web/core/host.js (same messages, same proofs), view-only (Android lets apps read
 * the screen, but not inject touches without an accessibility service).
 */
class HostCore(private val ctx: Context, private val projectionData: Intent, private val listener: Listener) : SignalHub.Listener {

    interface Listener {
        fun onStatus(status: String)
        fun onViewers(list: List<Viewer>)
        fun onNotice(title: String, text: String)
        fun onProjectionStopped()
    }

    val code: String = Crypto.randomDigits(9)
    val password: String = Crypto.randomPassword(10)
    private val deviceName = "${Build.MANUFACTURER.replaceFirstChar { it.uppercase() }} ${Build.MODEL} (telefon)".take(60)

    private var authKey = ByteArray(0)
    private var egl: EglBase? = null
    private var factory: PeerConnectionFactory? = null
    private var capturer: ScreenCapturerAndroid? = null
    private var helper: SurfaceTextureHelper? = null
    private var source: VideoSource? = null
    private var track: VideoTrack? = null
    private var hub: SignalHub? = null
    private val sessions = LinkedHashMap<String, Session>()
    private var capW = 720
    private var capH = 1280
    private var stopped = false

    // 5 wrong passwords in a row -> refuse new attempts for 30 s, doubling up to 15 min
    private var fails = 0
    private var lockUntil = 0L
    private var lockMs = 30_000L

    companion object {
        private var initialized = false
        private const val FPS = 30
    }

    /** Runs on [Exec]. Must be called after the foreground service has started (Android 10+). */
    fun start() {
        authKey = Crypto.authKey(password, code)
        if (!initialized) {
            PeerConnectionFactory.initialize(PeerConnectionFactory.InitializationOptions.builder(ctx.applicationContext).createInitializationOptions())
            initialized = true
        }
        val eglBase = EglBase.create().also { egl = it }
        factory = PeerConnectionFactory.builder()
            .setVideoEncoderFactory(DefaultVideoEncoderFactory(eglBase.eglBaseContext, true, true))
            .setVideoDecoderFactory(DefaultVideoDecoderFactory(eglBase.eglBaseContext))
            .createPeerConnectionFactory()

        val cap = ScreenCapturerAndroid(projectionData, object : MediaProjection.Callback() {
            override fun onStop() { Exec.post { if (!stopped) listener.onProjectionStopped() } }
        })
        val h = SurfaceTextureHelper.create("korpu-capture", eglBase.eglBaseContext)
        val src = factory!!.createVideoSource(true)
        cap.initialize(h, ctx.applicationContext, src.capturerObserver)
        measure()
        cap.startCapture(capW, capH, FPS)
        capturer = cap; helper = h; source = src
        track = factory!!.createVideoTrack("screen0", src)

        hub = SignalHub(code, this).also { it.start(K.HOST_PREFIX + code) }
    }

    /** Capture size: the real screen, longest side at most 1920 (what phone H.264 encoders handle everywhere). */
    private fun measure() {
        val dm = DisplayMetrics()
        val display = ctx.getSystemService(DisplayManager::class.java).getDisplay(Display.DEFAULT_DISPLAY)
        @Suppress("DEPRECATION") display.getRealMetrics(dm)
        val w = max(1, dm.widthPixels); val hgt = max(1, dm.heightPixels)
        val scale = min(1.0, 1920.0 / max(w, hgt))
        capW = ((w * scale).toInt()) and 0x7ffffffe
        capH = ((hgt * scale).toInt()) and 0x7ffffffe
    }

    /** The phone turned: re-size the capture so the picture is not squeezed. */
    fun onRotate() {
        val cap = capturer ?: return
        val (ow, oh) = capW to capH
        measure()
        if (ow == capW && oh == capH) return
        cap.changeCaptureFormat(capW, capH, FPS)
        for (s in sessions.values) if (s.authed) s.sendStream()
    }

    fun stop() {
        if (stopped) return
        stopped = true
        hub?.stop(); hub = null
        for (s in sessions.values.toList()) s.close("stopped", "stopped")
        // Sessions dispose their PeerConnections ~300 ms later on this same thread; tear the factory down after that.
        Exec.after(800) {
            try { capturer?.stopCapture() } catch (e: Exception) { Log.w(K.TAG, "stopCapture", e) }
            capturer?.dispose(); capturer = null
            track?.dispose(); track = null
            source?.dispose(); source = null
            helper?.dispose(); helper = null
            factory?.dispose(); factory = null
            egl?.release(); egl = null
        }
    }

    fun kick(sid: String) { sessions[sid]?.close("kicked", "kicked") }

    // ---- signaling ---------------------------------------------------------------------------------
    override fun onSignalState(state: String) { listener.onStatus(state) }

    override fun onSignalMessage(m: SigMessage) {
        if (stopped) return
        val sid = m.payload.optString("connectionId")
        if (sid.isEmpty()) return
        when (m.type) {
            "OFFER" -> {
                val meta = m.payload.optJSONObject("metadata") ?: return
                val sdp = m.payload.optJSONObject("sdp")?.optString("sdp").orEmpty()
                if (meta.optString("app") != K.APP || sdp.isEmpty() || sessions.containsKey(sid)) return
                if (sessions.size >= 8) {
                    val stale = sessions.values.firstOrNull { !it.authed } ?: return
                    stale.close("evicted", null)
                }
                val s = Session(m.src, sid, sdp, meta.optString("name").ifEmpty { "Naməlum cihaz" }.take(60))
                sessions[sid] = s
                publish()
                s.begin()
            }
            "CANDIDATE" -> {
                val s = sessions[sid] ?: return
                if (s.peer == m.src) s.addCandidate(m.payload)
            }
        }
    }

    private fun publish() {
        listener.onViewers(sessions.values.filter { it.state != "closed" }.map { Viewer(it.sid, it.name, it.state) })
    }

    private fun canTry() = System.currentTimeMillis() >= lockUntil
    private fun noteFail() {
        if (++fails >= 5) {
            val ms = lockMs
            lockUntil = System.currentTimeMillis() + ms
            lockMs = min(lockMs * 2, 15 * 60_000L)
            fails = 0
            listener.onNotice("Şübhəli cəhdlər", "Ardıcıl 5 yanlış şifrə. Yeni cəhdlər ${ms / 1000} saniyə bloklandı.")
        }
    }
    private fun noteSuccess() { fails = 0; lockMs = 30_000L }

    // ---- one viewer ----------------------------------------------------------------------------------
    inner class Session(val peer: String, val sid: String, private val offerSdp: String, var name: String) {
        var state = "negotiating"
        var authed = false
        private var pc: PeerConnection? = null
        private var ctrl: DataChannel? = null
        private val others = ArrayList<DataChannel>()
        private var videoSender: RtpSender? = null
        private val pending = ArrayList<IceCandidate>()
        private var remoteSet = false
        private var helloSent = false
        private var nonce = ""
        private val timers = ArrayList<ScheduledFuture<*>>()

        private fun after(ms: Long, fn: () -> Unit) { timers += Exec.after(ms, fn) }

        fun begin() {
            val f = factory ?: return close("error", null)
            val ice = K.STUN.map { PeerConnection.IceServer.builder(it).createIceServer() }
            val cfg = PeerConnection.RTCConfiguration(ice).apply {
                sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
                bundlePolicy = PeerConnection.BundlePolicy.MAXBUNDLE
                rtcpMuxPolicy = PeerConnection.RtcpMuxPolicy.REQUIRE
            }
            val p = f.createPeerConnection(cfg, object : PeerConnection.Observer {
                override fun onIceCandidate(c: IceCandidate) {
                    Exec.post {
                        val cand = JSONObject().put("candidate", c.sdp).put("sdpMid", c.sdpMid).put("sdpMLineIndex", c.sdpMLineIndex)
                        hub?.send(peer, "CANDIDATE", JSONObject().put("candidate", cand).put("type", "media").put("connectionId", sid))
                    }
                }
                override fun onDataChannel(dc: DataChannel) { Exec.post { onChannel(dc) } }
                override fun onConnectionChange(newState: PeerConnection.PeerConnectionState) {
                    Exec.post {
                        when (newState) {
                            PeerConnection.PeerConnectionState.FAILED, PeerConnection.PeerConnectionState.CLOSED -> close("ice", null)
                            PeerConnection.PeerConnectionState.DISCONNECTED -> after(10_000) {
                                if (pc?.connectionState() == PeerConnection.PeerConnectionState.DISCONNECTED) close("ice", null)
                            }
                            else -> {}
                        }
                    }
                }
                override fun onSignalingChange(s: PeerConnection.SignalingState) {}
                override fun onIceConnectionChange(s: PeerConnection.IceConnectionState) {}
                override fun onIceConnectionReceivingChange(b: Boolean) {}
                override fun onIceGatheringChange(s: PeerConnection.IceGatheringState) {}
                override fun onIceCandidatesRemoved(c: Array<out IceCandidate>) {}
                override fun onAddStream(s: MediaStream) {}
                override fun onRemoveStream(s: MediaStream) {}
                override fun onRenegotiationNeeded() {}
                override fun onAddTrack(r: RtpReceiver, s: Array<out MediaStream>) {}
            }) ?: return close("error", null)
            pc = p
            p.setRemoteDescription(object : Sdp() {
                override fun onSetSuccess() { Exec.post { afterRemote() } }
                override fun onSetFailure(error: String?) { Exec.post { Log.w(K.TAG, "remote sdp: $error"); close("sdp", null) } }
            }, SessionDescription(SessionDescription.Type.OFFER, offerSdp))
            // An attempt whose channel never opens is dropped (viewers retry with a fresh connection).
            after(20_000) { if (ctrl?.state() != DataChannel.State.OPEN) close("ice-timeout", null) }
            after(90_000) { if (!authed) close("auth-timeout", null) }
        }

        private fun afterRemote() {
            val p = pc ?: return
            remoteSet = true
            for (c in pending) p.addIceCandidate(c)
            pending.clear()
            for (t in p.transceivers) {
                t.setDirection(RtpTransceiver.RtpTransceiverDirection.SEND_ONLY)
                if (t.mediaType == MediaStreamTrack.MediaType.MEDIA_TYPE_VIDEO && videoSender == null) {
                    t.sender.setTrack(track, false)
                    videoSender = t.sender
                }
            }
            p.createAnswer(object : Sdp() {
                override fun onCreateSuccess(desc: SessionDescription) {
                    Exec.post {
                        val pc2 = pc ?: return@post
                        pc2.setLocalDescription(object : Sdp() {
                            override fun onSetSuccess() { Exec.post { sendAnswer() } }
                            override fun onSetFailure(error: String?) { Exec.post { close("sdp", null) } }
                        }, desc)
                    }
                }
                override fun onCreateFailure(error: String?) { Exec.post { Log.w(K.TAG, "answer: $error"); close("sdp", null) } }
            }, MediaConstraints())
        }

        private fun sendAnswer() {
            val p = pc ?: return
            val sdp = p.localDescription?.description ?: return
            hub?.send(peer, "ANSWER", JSONObject()
                .put("sdp", JSONObject().put("type", "answer").put("sdp", sdp))
                .put("type", "media").put("connectionId", sid).put("browser", "chrome"))
            applyEncoding(8000, FPS)
        }

        /** Viewer preferences (same shape as the desktop host's); a phone encoder is capped at 12 Mbit/s and 30 fps. */
        private fun applyPrefs(pr: JSONObject) {
            applyEncoding(pr.optInt("kbps", 8000).coerceIn(500, 12_000), pr.optInt("fps", FPS).coerceIn(5, FPS))
        }

        private fun applyEncoding(kbps: Int, fps: Int) {
            val s = videoSender ?: return
            val params = s.parameters
            params.encodings.firstOrNull()?.let { e ->
                e.maxBitrateBps = kbps * 1000
                e.maxFramerate = fps
            }
            params.degradationPreference = RtpParameters.DegradationPreference.BALANCED
            s.setParameters(params)
        }

        fun addCandidate(payload: JSONObject) {
            if (state == "closed") return
            val c = payload.optJSONObject("candidate") ?: return
            val cand = c.optString("candidate")
            if (cand == K.LEAVE_CANDIDATE) { if (!authed) close("left", null); return }
            if (cand.isEmpty()) return
            val mid = if (c.isNull("sdpMid")) "0" else c.optString("sdpMid", "0")
            val ic = IceCandidate(mid, c.optInt("sdpMLineIndex", 0), cand)
            if (remoteSet) pc?.addIceCandidate(ic) else pending += ic
        }

        private fun onChannel(dc: DataChannel) {
            if (state == "closed") { dc.dispose(); return }
            if (dc.label() == "ctrl") {
                ctrl = dc
                dc.registerObserver(object : DataChannel.Observer {
                    override fun onBufferedAmountChange(previousAmount: Long) {}
                    override fun onStateChange() {
                        Exec.post {
                            when (dc.state()) {
                                DataChannel.State.OPEN -> hello()
                                DataChannel.State.CLOSED -> close("closed", null)
                                else -> {}
                            }
                        }
                    }
                    override fun onMessage(buffer: DataChannel.Buffer) {
                        if (buffer.binary) return
                        val bytes = ByteArray(buffer.data.remaining())
                        buffer.data.get(bytes)
                        val text = String(bytes, Charsets.UTF_8)
                        Exec.post { onCtrl(text) }
                    }
                })
                if (dc.state() == DataChannel.State.OPEN) hello()
            } else {
                // "mouse" (input) and "file:*": this host is view-only and receives no files. Incoming data is
                // drained and dropped (an unobserved channel would queue it).
                others += dc
                dc.registerObserver(object : DataChannel.Observer {
                    override fun onBufferedAmountChange(previousAmount: Long) {}
                    override fun onStateChange() {}
                    override fun onMessage(buffer: DataChannel.Buffer) {}
                })
                if (dc.label() != "mouse") dc.close()
            }
        }

        private fun send(obj: JSONObject): Boolean {
            val dc = ctrl ?: return false
            if (dc.state() != DataChannel.State.OPEN) return false
            return dc.send(DataChannel.Buffer(ByteBuffer.wrap(obj.toString().toByteArray(Charsets.UTF_8)), false))
        }

        private fun hello() {
            if (helloSent) return
            helloSent = true
            nonce = Crypto.randomHex(16)
            state = "auth"
            publish()
            send(JSONObject().put("t", "hello").put("v", K.PROTO).put("nonce", nonce).put("name", deviceName).put("approval", false))
        }

        private fun onCtrl(raw: String) {
            if (raw.startsWith("[")) return // input: not supported on a phone host
            val m = try { JSONObject(raw) } catch (_: Exception) { return }
            if (!authed) { if (m.optString("t") == "auth") auth(m); return }
            when (m.optString("t")) {
                "ping" -> send(JSONObject().put("t", "pong").put("ts", m.opt("ts")))
                "prefs" -> m.optJSONObject("prefs")?.let { applyPrefs(it) }
                "bye" -> close("bye", null)
            }
        }

        private fun auth(m: JSONObject) {
            val p = pc ?: return
            val fpPair = "${Crypto.fingerprint(p.localDescription?.description)}|${Crypto.fingerprint(p.remoteDescription?.description)}"
            name = m.optString("name", name).ifEmpty { name }.take(60)
            val proof = if (m.isNull("proof")) "" else m.optString("proof")
            if (proof.isEmpty()) return reject("need-password")
            if (!canTry()) return reject("locked", ((lockUntil - System.currentTimeMillis()) / 1000 + 1).toInt())
            val vNonce = m.optString("nonce")
            val expect = Crypto.proof(authKey, "V", nonce, vNonce, fpPair)
            if (!Crypto.safeEquals(expect, proof)) { noteFail(); return reject("auth") }
            noteSuccess()
            val hostProof = Crypto.proof(authKey, "H", vNonce, nonce, fpPair)
            authed = true
            state = "active"
            val display = JSONObject().put("id", "1").put("name", "Telefon ekranı").put("width", capW).put("height", capH).put("primary", true)
            send(JSONObject().put("t", "auth-ok").put("proof", hostProof)
                .put("host", JSONObject().put("name", deviceName).put("v", K.VERSION).put("viewOnly", true))
                .put("displays", JSONArray().put(display)).put("display", "1"))
            m.optJSONObject("prefs")?.let { applyPrefs(it) }
            sendStream()
            publish()
            listener.onNotice("Yeni qoşulma", "$name ekranınıza baxır.")
        }

        fun sendStream() {
            send(JSONObject().put("t", "stream").put("display", "1").put("w", capW).put("h", capH).put("audio", false))
        }

        private fun reject(reason: String, retryAfter: Int? = null) {
            val o = JSONObject().put("t", "auth-fail").put("reason", reason)
            if (retryAfter != null) o.put("retryAfter", retryAfter)
            send(o)
            after(400) { close("rejected", null) }
        }

        fun close(reason: String, notify: String?) {
            if (state == "closed") return
            if (notify != null) send(JSONObject().put("t", "bye").put("reason", notify))
            val wasAuthed = authed
            state = "closed"
            authed = false
            timers.forEach { it.cancel(false) }
            timers.clear()
            sessions.remove(sid)
            publish()
            if (wasAuthed && reason != "stopped") listener.onNotice("Qoşulma bitdi", "$name ayrıldı.")
            val p = pc; pc = null
            val channels = listOfNotNull(ctrl) + others
            ctrl = null; others.clear()
            Exec.after(if (notify != null) 300L else 0L) {
                for (dc in channels) { try { dc.unregisterObserver(); dc.close(); dc.dispose() } catch (_: Exception) {} }
                try { p?.dispose() } catch (e: Exception) { Log.w(K.TAG, "pc dispose", e) }
            }
            Log.i(K.TAG, "session $sid closed: $reason")
        }
    }
}

data class Viewer(val sid: String, val name: String, val state: String)

/** SdpObserver with no-op defaults. */
open class Sdp : SdpObserver {
    override fun onCreateSuccess(desc: SessionDescription) {}
    override fun onSetSuccess() {}
    override fun onCreateFailure(error: String?) {}
    override fun onSetFailure(error: String?) {}
}
