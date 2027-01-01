package app.codeconnect.mobile

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Bundle
import android.webkit.*
import android.widget.Toast

class MainActivity : Activity() {
    private lateinit var web: WebView
    private var uploadCallback: ValueCallback<Array<Uri>>? = null
    private var pendingWebPermission: PermissionRequest? = null

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.statusBarColor = android.graphics.Color.rgb(8, 15, 27)
        window.navigationBarColor = android.graphics.Color.rgb(8, 15, 27)

        web = WebView(this)
        web.setBackgroundColor(android.graphics.Color.rgb(8, 15, 27))
        web.settings.javaScriptEnabled = true
        web.settings.domStorageEnabled = true
        web.settings.databaseEnabled = true
        web.settings.mediaPlaybackRequiresUserGesture = false
        web.settings.allowFileAccess = false
        web.settings.allowContentAccess = true
        web.settings.javaScriptCanOpenWindowsAutomatically = false
        web.settings.setSupportMultipleWindows(false)
        web.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                val uri = request.url
                if (uri.host == "codeconnect13.lovable.app" && !uri.path.orEmpty().startsWith("/api")) {
                    val assetPath = "site" + (uri.path?.ifEmpty { "/" } ?: "/")
                    return try {
                        val stream = assets.open(assetPath)
                        val ext = assetPath.substringAfterLast('.', "")
                        val mime = android.webkit.MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext) ?: "application/octet-stream"
                        WebResourceResponse(mime, null, stream)
                    } catch (_: Exception) { null }
                }
                return null
            }

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val uri = request.url
                if (uri.scheme == "https" && (uri.host == "codeconnect13.lovable.app" || uri.host == "accounts.google.com")) return false
                if (uri.scheme == "http" || uri.scheme == "https") {
                    startActivity(Intent(Intent.ACTION_VIEW, uri))
                    return true
                }
                return true
            }
        }
        web.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(
                view: WebView,
                filePathCallback: ValueCallback<Array<Uri>>,
                fileChooserParams: FileChooserParams
            ): Boolean {
                uploadCallback?.onReceiveValue(null)
                uploadCallback = filePathCallback
                val pick = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "*/*"
                    putExtra(Intent.EXTRA_ALLOW_MULTIPLE, fileChooserParams.mode == FileChooserParams.MODE_OPEN_MULTIPLE)
                }
                startActivityForResult(Intent.createChooser(pick, "Choose a file"), FILE_PICKER_REQUEST)
                return true
            }

            override fun onPermissionRequest(request: PermissionRequest) {
                runOnUiThread {
                    if (request.origin.host != "codeconnect13.lovable.app") {
                        request.deny()
                        return@runOnUiThread
                    }
                    val allowed = request.resources.filter {
                        it == PermissionRequest.RESOURCE_AUDIO_CAPTURE || it == PermissionRequest.RESOURCE_VIDEO_CAPTURE
                    }.toTypedArray()
                    if (allowed.isEmpty()) {
                        request.deny()
                        return@runOnUiThread
                    }
                    val required = buildList {
                        if (PermissionRequest.RESOURCE_AUDIO_CAPTURE in allowed) add(Manifest.permission.RECORD_AUDIO)
                        if (PermissionRequest.RESOURCE_VIDEO_CAPTURE in allowed) add(Manifest.permission.CAMERA)
                    }
                    if (required.all { checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED }) {
                        request.grant(allowed)
                    } else if (pendingWebPermission == null) {
                        pendingWebPermission = request
                        requestPermissions(required.toTypedArray(), WEB_PERMISSION_REQUEST)
                    } else {
                        request.deny()
                    }
                }
            }
        }
        setContentView(web)
        if (savedInstanceState == null) {
            val html = assets.open("site/index.html").bufferedReader().use { it.readText() }
            web.loadDataWithBaseURL("https://codeconnect13.lovable.app/", html, "text/html", "UTF-8", null)
        } else web.restoreState(savedInstanceState)
    }

    @Deprecated("Legacy activity result API required for broad Android compatibility")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == FILE_PICKER_REQUEST) {
            val callback = uploadCallback
            uploadCallback = null
            if (callback != null) {
                val results = if (resultCode == RESULT_OK && data != null) {
                    WebChromeClient.FileChooserParams.parseResult(resultCode, data)
                } else null
                callback.onReceiveValue(results)
            }
        }
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, results: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, results)
        if (requestCode != WEB_PERMISSION_REQUEST) return
        val request = pendingWebPermission ?: return
        pendingWebPermission = null
        val granted = permissions.indices.all { results.getOrNull(it) == PackageManager.PERMISSION_GRANTED }
        if (granted) {
            val resources = request.resources.filter {
                (it != PermissionRequest.RESOURCE_AUDIO_CAPTURE || checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) &&
                (it != PermissionRequest.RESOURCE_VIDEO_CAPTURE || checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED)
            }.toTypedArray()
            if (resources.isNotEmpty()) request.grant(resources) else request.deny()
        } else {
            request.deny()
            Toast.makeText(this, "Allow microphone or camera access in Android settings to use calls.", Toast.LENGTH_LONG).show()
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        web.saveState(outState)
        super.onSaveInstanceState(outState)
    }

    @Deprecated("Use system back handling on newer Android versions")
    override fun onBackPressed() {
        if (::web.isInitialized && web.canGoBack()) web.goBack() else super.onBackPressed()
    }

    override fun onDestroy() {
        uploadCallback?.onReceiveValue(null)
        uploadCallback = null
        web.destroy()
        super.onDestroy()
    }

    companion object {
        private const val FILE_PICKER_REQUEST = 4101
        private const val WEB_PERMISSION_REQUEST = 4102
    }
}
