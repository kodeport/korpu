package az.korpu.app

import android.util.Base64
import android.util.Log
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import kotlin.experimental.xor

/** Protocol constants shared with the desktop app and the web viewer (src/web/core/util.js). */
object K {
    const val TAG = "Korpu"
    const val APP = "korpu"
    const val PROTO = 1
    val VERSION: String = BuildConfig.VERSION_NAME
    const val HOST_PREFIX = "korpu-"
    /** Sent as a CANDIDATE when a viewer abandons an attempt. */
    const val LEAVE_CANDIDATE = "korpu:leave"
    const val PEERJS_URL = "wss://0.peerjs.com:443/peerjs"
    val MQTT_BROKERS = listOf(
        "emqx" to "wss://broker.emqx.io:8084/mqtt",
        "hivemq" to "wss://broker.hivemq.com:8884/mqtt",
    )
    val STUN = listOf("stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302", "stun:stun.cloudflare.com:3478")
    const val SITE = "https://korpu-remote.netlify.app"
}

/** One thread owns all host state: signaling, sessions, timers. Callbacks from OkHttp and WebRTC hop onto it. */
object Exec {
    private val ex: ScheduledExecutorService = Executors.newSingleThreadScheduledExecutor { r -> Thread(r, "korpu-core").apply { isDaemon = true } }

    private fun guard(fn: () -> Unit) = Runnable {
        try { fn() } catch (t: Throwable) { Log.e(K.TAG, "task failed", t) }
    }

    fun post(fn: () -> Unit) { ex.execute(guard(fn)) }
    fun after(ms: Long, fn: () -> Unit): ScheduledFuture<*> = ex.schedule(guard(fn), ms, TimeUnit.MILLISECONDS)
    fun every(ms: Long, fn: () -> Unit): ScheduledFuture<*> = ex.scheduleWithFixedDelay(guard(fn), ms, ms, TimeUnit.MILLISECONDS)
}

/** Crypto identical to src/web/core/sdp.js (auth) and signal.js (MQTT envelope). */
object Crypto {
    private val rnd = SecureRandom()
    private const val PASS_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"

    fun randomBytes(n: Int) = ByteArray(n).also { rnd.nextBytes(it) }
    fun hex(b: ByteArray): String = b.joinToString("") { "%02x".format(it.toInt() and 0xff) }
    fun randomHex(n: Int) = hex(randomBytes(n))
    fun randomDigits(n: Int): String {
        val sb = StringBuilder().append(1 + rnd.nextInt(9))
        while (sb.length < n) sb.append(rnd.nextInt(10))
        return sb.toString()
    }
    fun randomPassword(n: Int = 10) = buildString { repeat(n) { append(PASS_ALPHABET[rnd.nextInt(PASS_ALPHABET.length)]) } }
    fun formatCode(code: String) = code.chunked(3).joinToString(" ")

    fun b64(b: ByteArray): String = Base64.encodeToString(b, Base64.NO_WRAP)
    fun sha256(s: String): ByteArray = MessageDigest.getInstance("SHA-256").digest(s.toByteArray(Charsets.UTF_8))

    private fun hmac(key: ByteArray, data: ByteArray): ByteArray {
        val m = Mac.getInstance("HmacSHA256")
        m.init(SecretKeySpec(key, "HmacSHA256"))
        return m.doFinal(data)
    }

    /** PBKDF2-HMAC-SHA256, one 32-byte block (what WebCrypto derives for a 256-bit HMAC key). */
    private fun pbkdf2(password: String, salt: String, iterations: Int): ByteArray {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(password.toByteArray(Charsets.UTF_8), "HmacSHA256"))
        mac.update(salt.toByteArray(Charsets.UTF_8))
        mac.update(byteArrayOf(0, 0, 0, 1))
        var u = mac.doFinal()
        val t = u.copyOf()
        for (i in 2..iterations) {
            u = mac.doFinal(u)
            for (j in t.indices) t[j] = t[j] xor u[j]
        }
        return t
    }

    /** HMAC key both sides derive from the password: PBKDF2(password, "korpu/v1/<code>", 120 000). */
    fun authKey(password: String, code: String): ByteArray = pbkdf2(password, "korpu/v1/$code", 120_000)

    fun proof(key: ByteArray, vararg parts: String): String = b64(hmac(key, parts.joinToString("|").toByteArray(Charsets.UTF_8)))

    fun safeEquals(a: String, b: String): Boolean = MessageDigest.isEqual(a.toByteArray(Charsets.UTF_8), b.toByteArray(Charsets.UTF_8))

    /** "sha-256 AB:CD:…" from an SDP; the proofs are bound to it, so a relaying server cannot sit in the middle. */
    fun fingerprint(sdp: String?): String {
        val m = Regex("^a=fingerprint:(\\S+) (\\S+)", RegexOption.MULTILINE).find(sdp ?: "") ?: return ""
        return "${m.groupValues[1].lowercase()} ${m.groupValues[2].uppercase()}"
    }

    /** AES-256-GCM key for the MQTT channels: SHA-256("korpu/sig/v1/<code>"). */
    fun sigKey(code: String): ByteArray = sha256("korpu/sig/v1/$code")
    fun inboxTopic(peerId: String) = "korpu/v1/" + hex(sha256("korpu/inbox/v1/$peerId").copyOf(20))

    /** iv(12) ‖ ciphertext ‖ tag(16) — the WebCrypto layout. */
    fun seal(key: ByteArray, plain: ByteArray): ByteArray {
        val iv = randomBytes(12)
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, iv))
        return iv + c.doFinal(plain)
    }

    fun open(key: ByteArray, data: ByteArray): ByteArray? {
        if (data.size < 12 + 16 + 1) return null
        return try {
            val c = Cipher.getInstance("AES/GCM/NoPadding")
            c.init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, data, 0, 12))
            c.doFinal(data, 12, data.size - 12)
        } catch (_: Exception) { null }
    }
}
