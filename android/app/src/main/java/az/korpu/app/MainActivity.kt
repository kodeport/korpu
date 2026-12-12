package az.korpu.app

import android.Manifest
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.content.pm.PackageManager
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PersistableBundle
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.view.inputmethod.EditorInfo
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.isVisible
import com.google.android.material.button.MaterialButton

class MainActivity : AppCompatActivity() {

    private lateinit var idle: View
    private lateinit var live: View
    private lateinit var statusDot: View
    private lateinit var statusText: TextView
    private lateinit var codeText: TextView
    private lateinit var passText: TextView
    private lateinit var viewersBox: LinearLayout
    private lateinit var noViewers: TextView
    private lateinit var codeInput: EditText

    private val render: () -> Unit = { render() }

    private val projection = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { r ->
        val data = r.data
        if (r.resultCode == RESULT_OK && data != null) ShareService.start(this, data)
        else toast("Ekranı paylaşmaq üçün Android-in icazəsi lazımdır.")
    }

    private val notifPermission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { askProjection() }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        setContentView(R.layout.activity_main)

        val root = findViewById<View>(R.id.root)
        ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
            val i = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime())
            v.setPadding(i.left, i.top, i.right, i.bottom)
            WindowInsetsCompat.CONSUMED
        }

        idle = findViewById(R.id.shareIdle)
        live = findViewById(R.id.shareLive)
        statusDot = findViewById(R.id.statusDot)
        statusText = findViewById(R.id.statusText)
        codeText = findViewById(R.id.codeText)
        passText = findViewById(R.id.passText)
        viewersBox = findViewById(R.id.viewers)
        noViewers = findViewById(R.id.noViewers)
        codeInput = findViewById(R.id.codeInput)

        findViewById<TextView>(R.id.version).text = "v${K.VERSION}"
        findViewById<View>(R.id.btnShare).setOnClickListener { startShare() }
        findViewById<View>(R.id.btnStop).setOnClickListener { ShareService.stop(this) }
        findViewById<View>(R.id.btnCopy).setOnClickListener { copyCredentials() }
        findViewById<View>(R.id.btnSend).setOnClickListener { sendCredentials() }
        findViewById<View>(R.id.btnConnect).setOnClickListener { connect() }
        findViewById<View>(R.id.footer).setOnClickListener {
            startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://github.com/kodeport/korpu")))
        }

        codeInput.inputType = InputType.TYPE_CLASS_NUMBER
        codeInput.setOnEditorActionListener { _, action, _ -> if (action == EditorInfo.IME_ACTION_GO) { connect(); true } else false }
    }

    override fun onStart() {
        super.onStart()
        ShareState.listen(render)
        render()
    }

    override fun onStop() {
        ShareState.unlisten(render)
        super.onStop()
    }

    // ---- share -------------------------------------------------------------------------------------
    private fun startShare() {
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            notifPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
        } else askProjection()
    }

    private fun askProjection() {
        val mpm = getSystemService(MediaProjectionManager::class.java)
        projection.launch(mpm.createScreenCaptureIntent())
    }

    private fun shareText(): String {
        val s = ShareState
        return "Körpü ilə ekranıma bax:\n${K.SITE}/qosul?code=${s.code}\n\nKod: ${Crypto.formatCode(s.code)}\nŞifrə: ${s.password}"
    }

    private fun copyCredentials() {
        val cm = getSystemService(ClipboardManager::class.java)
        val clip = ClipData.newPlainText("Körpü", shareText())
        // Android 13+ hides clipboard previews of data marked sensitive (the password is in it).
        clip.description.extras = PersistableBundle().apply {
            putBoolean("android.content.extra.IS_SENSITIVE", true)
        }
        cm.setPrimaryClip(clip)
        if (Build.VERSION.SDK_INT < 33) toast("Kopyalandı")
    }

    private fun sendCredentials() {
        val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, shareText())
        startActivity(Intent.createChooser(send, "Kodu göndər"))
    }

    // ---- connect -------------------------------------------------------------------------------------
    private fun connect() {
        val code = codeInput.text.toString().filter { it.isDigit() }
        val i = Intent(this, ConnectActivity::class.java)
        if (code.length == 9) i.putExtra(ConnectActivity.EXTRA_CODE, code)
        startActivity(i)
    }

    // ---- render ----------------------------------------------------------------------------------------
    private fun render() {
        val s = ShareState
        s.error?.let { toast(it); s.clearError() }
        idle.isVisible = !s.running
        live.isVisible = s.running
        if (!s.running) return

        codeText.text = Crypto.formatCode(s.code)
        passText.text = s.password
        val active = s.viewers.count { it.state == "active" }
        val (color, text) = when {
            active > 0 -> R.color.ok to "$active nəfər baxır"
            s.status == "open" -> R.color.ok to "Hazır — qoşulma gözlənilir"
            s.status == "reconnecting" -> R.color.warn to "Şəbəkə bərpa olunur…"
            else -> R.color.warn to "Serverə qoşulur…"
        }
        statusDot.background.mutate().setTint(ContextCompat.getColor(this, color))
        statusText.text = text

        viewersBox.removeAllViews()
        noViewers.isVisible = s.viewers.isEmpty()
        for (v in s.viewers) viewersBox.addView(viewerRow(v))
    }

    private fun viewerRow(v: Viewer): View {
        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(0, dp(6), 0, dp(6))
        }
        val col = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        col.addView(TextView(this).apply {
            text = v.name
            setTextColor(ContextCompat.getColor(context, R.color.paper))
            textSize = 15f
        })
        col.addView(TextView(this).apply {
            text = when (v.state) { "active" -> "baxır"; "auth" -> "şifrəni yoxlayır"; else -> "qoşulur" }
            setTextColor(ContextCompat.getColor(context, R.color.muted))
            textSize = 12f
        })
        row.addView(col, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
        val kick = MaterialButton(this, null, com.google.android.material.R.attr.materialButtonOutlinedStyle).apply {
            text = "Ayır"
            setOnClickListener { ShareService.kick(v.sid) }
        }
        row.addView(kick)
        return row
    }

    private fun dp(n: Int) = (n * resources.displayMetrics.density).toInt()
    private fun toast(s: String) = Toast.makeText(this, s, Toast.LENGTH_LONG).show()
}
