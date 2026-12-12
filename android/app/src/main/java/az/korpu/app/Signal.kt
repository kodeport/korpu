package az.korpu.app

import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.net.URLEncoder
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import kotlin.random.Random

/** A signaling message in PeerJS shape: OFFER / ANSWER / CANDIDATE with a JSON payload. */
class SigMessage(val type: String, val src: String, val payload: JSONObject)

object Net {
    val http: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .build()
}

/** One signaling path. All methods run on [Exec]. */
abstract class Channel(val name: String, protected val hub: SignalHub) {
    var state = "closed"; private set
    protected var stopped = true
    protected var backoff = 1000L
    private var retry: ScheduledFuture<*>? = null
    lateinit var id: String

    abstract fun connect()
    abstract fun send(dst: String, type: String, payload: JSONObject): Boolean
    open fun closeSocket() {}

    fun start(id: String) { this.id = id; stopped = false; connect() }

    fun stop() {
        stopped = true
        retry?.cancel(false)
        closeSocket()
        setState("closed")
    }

    protected fun setState(s: String) { if (state != s) { state = s; hub.channelState() } }

    protected fun scheduleRetry(fixed: Long? = null) {
        setState("reconnecting")
        val delay = fixed ?: backoff
        backoff = minOf(backoff * 2, 30_000L)
        retry?.cancel(false)
        retry = Exec.after(delay + Random.nextLong(400)) { connect() }
    }
}

/** The public PeerJS server's WebSocket protocol (same as src/web/core/signal.js `Signal`). */
class PeerJsChannel(hub: SignalHub, private val token: String) : Channel("peerjs", hub) {
    private var ws: WebSocket? = null
    private var hb: ScheduledFuture<*>? = null
    private var idTaken = false

    override fun connect() {
        if (stopped) return
        setState("connecting")
        idTaken = false
        val enc = { s: String -> URLEncoder.encode(s, "UTF-8") }
        val req = Request.Builder().url("${K.PEERJS_URL}?key=peerjs&id=${enc(id)}&token=${enc(token)}&version=1.5.5").build()
        lateinit var sock: WebSocket
        sock = Net.http.newWebSocket(req, object : WebSocketListener() {
            override fun onMessage(webSocket: WebSocket, text: String) { Exec.post { if (ws === webSocket) handle(text) } }
            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) { Exec.post { dropped(webSocket) } }
            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) { Exec.post { dropped(webSocket) } }
        })
        ws = sock
        Exec.after(12_000) { if (ws === sock && state != "open") sock.cancel() }
    }

    private fun handle(text: String) {
        val m = try { JSONObject(text) } catch (_: Exception) { return }
        when (val type = m.optString("type")) {
            "OPEN" -> {
                backoff = 1000L
                setState("open")
                hb?.cancel(false)
                hb = Exec.every(5000) { ws?.send("{\"type\":\"HEARTBEAT\"}") }
            }
            "ID-TAKEN" -> idTaken = true
            "OFFER", "ANSWER", "CANDIDATE" -> hub.incoming(SigMessage(type, m.optString("src"), m.optJSONObject("payload") ?: JSONObject()))
        }
    }

    private fun dropped(webSocket: WebSocket) {
        if (ws !== webSocket) return
        ws = null
        hb?.cancel(false)
        if (stopped) setState("closed") else scheduleRetry(if (idTaken) 5000L else null)
    }

    override fun closeSocket() {
        hb?.cancel(false)
        val s = ws; ws = null
        s?.close(1000, null)
    }

    override fun send(dst: String, type: String, payload: JSONObject): Boolean {
        val s = ws ?: return false
        if (state != "open") return false
        return s.send(JSONObject().put("type", type).put("payload", payload).put("dst", dst).toString())
    }
}

/** Backup path: MQTT 3.1.1 over WebSocket on a public broker; every message is AES-GCM sealed with the code's key. */
class MqttChannel(name: String, private val url: String, hub: SignalHub, private val key: ByteArray) : Channel(name, hub) {
    private var ws: WebSocket? = null
    private var buf = ByteArray(0)
    private var ka: ScheduledFuture<*>? = null
    private var pingWait: ScheduledFuture<*>? = null
    private val topics = HashMap<String, String>()

    private fun topic(peer: String) = topics.getOrPut(peer) { Crypto.inboxTopic(peer) }

    override fun connect() {
        if (stopped) return
        setState("connecting")
        val inbox = topic(id)
        buf = ByteArray(0)
        val req = Request.Builder().url(url).header("Sec-WebSocket-Protocol", "mqtt").build()
        lateinit var sock: WebSocket
        sock = Net.http.newWebSocket(req, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                val cid = "korpu-" + Crypto.randomHex(10)
                webSocket.send(packet(0x10, str("MQTT"), byteArrayOf(4, 0x02, 0, 30), str(cid)).toByteString())
            }
            override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                val data = bytes.toByteArray()
                Exec.post { if (ws === webSocket) { buf += data; drain(webSocket, inbox) } }
            }
            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) { Exec.post { dropped(webSocket) } }
            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) { Exec.post { dropped(webSocket) } }
        })
        ws = sock
        Exec.after(10_000) { if (ws === sock && state != "open") sock.cancel() }
    }

    private fun drain(sock: WebSocket, inbox: String) {
        while (true) {
            val b = buf
            if (b.size < 2) return
            var len = 0; var mul = 1; var i = 1; var byte: Int
            do {
                if (i >= b.size) return
                byte = b[i++].toInt() and 0xff
                len += (byte and 127) * mul; mul *= 128
            } while (byte and 128 != 0 && i < 5)
            if (b.size < i + len) return
            val type = (b[0].toInt() and 0xff) shr 4
            val body = b.copyOfRange(i, i + len)
            val qos = ((b[0].toInt() and 0xff) shr 1) and 3
            buf = b.copyOfRange(i + len, b.size)
            when (type) {
                2 -> { // CONNACK
                    if (body.size < 2 || body[1].toInt() != 0) { sock.cancel(); return }
                    sock.send(packet(0x82, byteArrayOf(0, 1), str(inbox), byteArrayOf(0)).toByteString())
                }
                9 -> { // SUBACK
                    backoff = 1000L
                    setState("open")
                    ka?.cancel(false)
                    ka = Exec.every(20_000) {
                        ws?.send(byteArrayOf(0xC0.toByte(), 0).toByteString())
                        pingWait?.cancel(false)
                        pingWait = Exec.after(10_000) { ws?.cancel() }
                    }
                }
                13 -> pingWait?.cancel(false) // PINGRESP
                3 -> { // PUBLISH
                    if (body.size < 2) continue
                    val tl = ((body[0].toInt() and 0xff) shl 8) or (body[1].toInt() and 0xff)
                    val start = 2 + tl + (if (qos > 0) 2 else 0)
                    if (start <= body.size) onPayload(body.copyOfRange(start, body.size))
                }
            }
        }
    }

    private fun onPayload(bytes: ByteArray) {
        val plain = Crypto.open(key, bytes) ?: return
        val m = try { JSONObject(String(plain, Charsets.UTF_8)) } catch (_: Exception) { return }
        if (m.optString("d") != id) return
        if (Math.abs(System.currentTimeMillis() - m.optLong("ts", 0)) > 10 * 60_000) return
        hub.incoming(SigMessage(m.optString("t"), m.optString("s"), m.optJSONObject("p") ?: JSONObject()))
    }

    private fun dropped(webSocket: WebSocket) {
        if (ws !== webSocket) return
        ws = null
        ka?.cancel(false); pingWait?.cancel(false)
        if (stopped) setState("closed") else scheduleRetry()
    }

    override fun closeSocket() {
        ka?.cancel(false); pingWait?.cancel(false)
        val s = ws; ws = null
        if (s != null) { s.send(byteArrayOf(0xE0.toByte(), 0).toByteString()); s.close(1000, null) }
    }

    override fun send(dst: String, type: String, payload: JSONObject): Boolean {
        val s = ws ?: return false
        if (state != "open") return false
        val msg = JSONObject().put("t", type).put("s", id).put("d", dst).put("p", payload).put("ts", System.currentTimeMillis())
        val sealed = Crypto.seal(key, msg.toString().toByteArray(Charsets.UTF_8))
        return s.send(packet(0x30, str(topic(dst)), sealed).toByteString())
    }

    private fun str(s: String): ByteArray {
        val b = s.toByteArray(Charsets.UTF_8)
        return byteArrayOf((b.size shr 8).toByte(), (b.size and 255).toByte()) + b
    }

    private fun packet(first: Int, vararg parts: ByteArray): ByteArray {
        val out = ByteArrayOutputStream()
        out.write(first)
        var n = parts.sumOf { it.size }
        do {
            var d = n % 128; n /= 128
            if (n > 0) d = d or 128
            out.write(d)
        } while (n > 0)
        for (p in parts) out.write(p)
        return out.toByteArray()
    }
}

/** Every channel at once; the first copy of each message wins (src/web/core/signal.js `SignalHub`). */
class SignalHub(code: String, private val listener: Listener) {
    interface Listener {
        fun onSignalState(state: String)
        fun onSignalMessage(m: SigMessage)
    }

    private val token = "a" + Crypto.randomHex(10)
    private val channels: List<Channel> = buildList {
        add(PeerJsChannel(this@SignalHub, token))
        val key = Crypto.sigKey(code)
        for ((n, u) in K.MQTT_BROKERS) add(MqttChannel(n, u, this@SignalHub, key))
    }
    private val seen = HashMap<String, Long>()
    private var state = "closed"
    private var sweep: ScheduledFuture<*>? = null

    fun start(id: String) {
        channels.forEach { it.start(id) }
        sweep = Exec.every(30_000) {
            val cut = System.currentTimeMillis() - 120_000
            seen.entries.removeAll { it.value < cut }
        }
    }

    fun stop() {
        sweep?.cancel(false)
        channels.forEach { it.stop() }
    }

    fun openCount() = channels.count { it.state == "open" }

    internal fun channelState() {
        val states = channels.map { it.state }
        val s = when {
            "open" in states -> "open"
            "connecting" in states -> "connecting"
            "reconnecting" in states -> "reconnecting"
            else -> "closed"
        }
        if (s != state) { state = s; listener.onSignalState(s) }
    }

    internal fun incoming(m: SigMessage) {
        val p = m.payload
        var key = "${m.type}|${m.src}|${p.optString("connectionId")}"
        if (m.type == "CANDIDATE") key += "|" + (p.optJSONObject("candidate")?.optString("candidate") ?: "")
        if (seen.containsKey(key)) return
        seen[key] = System.currentTimeMillis()
        listener.onSignalMessage(m)
    }

    fun send(dst: String, type: String, payload: JSONObject): Boolean {
        var any = false
        for (c in channels) if (c.state == "open" && c.send(dst, type, payload)) any = true
        return any
    }
}
