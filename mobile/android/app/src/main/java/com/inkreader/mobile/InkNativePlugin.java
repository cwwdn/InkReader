package com.inkreader.mobile;

import android.app.Activity;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Rect;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintManager;
import android.provider.DocumentsContract;
import android.provider.MediaStore;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.util.Base64;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.mlkit.vision.common.InputImage;
import com.google.mlkit.vision.text.Text;
import com.google.mlkit.vision.text.TextRecognition;
import com.google.mlkit.vision.text.TextRecognizer;
import com.google.mlkit.vision.text.chinese.ChineseTextRecognizerOptions;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Iterator;
import java.util.Locale;

/**
 * 墨阅安卓原生能力插件：
 *  - writeFileChunk / readFileChunk / deleteTempFile / saveTempFile：分块传输大文件（备份 ZIP），保存到系统“下载/墨阅”
 *  - httpRequest：原生 HTTP（WebDAV 上传/下载，流式读写缓存文件，支持 Basic Auth 与自签名/HTTP 地址）
 *  - pickFolder：系统文件夹选择器（SAF），返回可选电子书的 content URI
 *  - ttsSpeak / ttsStop：系统 TextToSpeech 朗读（供 Web 端 speechSynthesis shim 使用）
 *  - printHtml：离线 WebView 打印，调用系统打印服务（可“另存为 PDF”）
 *  - openExternal：系统浏览器打开外部链接
 */
@CapacitorPlugin(name = "InkNative")
public class InkNativePlugin extends Plugin {

    private static final String[] BOOK_EXTS = {
        ".epub", ".pdf", ".mobi", ".azw", ".azw3", ".txt", ".md", ".fb2",
        ".cbz", ".cbr", ".html", ".htm"
    };

    private TextToSpeech tts;
    private boolean ttsReady = false;
    private boolean ttsFailed = false;
    private PendingSpeak pendingSpeak;
    private WebView printWebView;

    private static class PendingSpeak {
        String text;
        String lang;
        String id;
        float rate;
        PluginCall call;
    }

    /* ================= 缓存文件分块传输 ================= */
    private File tempDir() {
        File dir = new File(getContext().getCacheDir(), "ink-tmp");
        if (!dir.exists()) dir.mkdirs();
        return dir;
    }

    private File tempFile(String name) {
        return new File(tempDir(), sanitizeName(name));
    }

    /** 追加写入临时文件；first=true 时先清空重建 */
    @PluginMethod
    public void writeFileChunk(PluginCall call) {
        String name = call.getString("name", "");
        String base64 = call.getString("base64", "");
        boolean first = Boolean.TRUE.equals(call.getBoolean("first", false));
        if (name == null || name.isEmpty()) {
            call.reject("缺少文件名");
            return;
        }
        try {
            byte[] data = Base64.decode(base64 == null ? "" : base64, Base64.DEFAULT);
            File file = tempFile(name);
            if (first && file.exists() && !file.delete()) {
                // 删除失败则截断重写
                try (FileOutputStream fos = new FileOutputStream(file, false)) { /* truncate */ }
            }
            try (FileOutputStream fos = new FileOutputStream(file, !first)) {
                fos.write(data);
            }
            JSObject ret = new JSObject();
            ret.put("path", file.getAbsolutePath());
            ret.put("size", file.length());
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("写入临时文件失败：" + msg(e));
        }
    }

    /** 分块读取临时文件 */
    @PluginMethod
    public void readFileChunk(PluginCall call) {
        String name = call.getString("name", "");
        long offset = call.getDouble("offset", 0d).longValue();
        int length = call.getInt("length", 512 * 1024);
        try {
            File file = tempFile(name);
            if (!file.exists()) throw new Exception("临时文件不存在");
            long total = file.length();
            if (offset < 0) offset = 0;
            if (offset > total) offset = total;
            int toRead = (int) Math.min((long) length, total - offset);
            byte[] buf = new byte[Math.max(0, toRead)];
            try (RandomAccessFile raf = new RandomAccessFile(file, "r")) {
                raf.seek(offset);
                int read = 0;
                while (read < toRead) {
                    int n = raf.read(buf, read, toRead - read);
                    if (n < 0) break;
                    read += n;
                }
                if (read != toRead) {
                    byte[] trimmed = new byte[read];
                    System.arraycopy(buf, 0, trimmed, 0, read);
                    buf = trimmed;
                }
            }
            JSObject ret = new JSObject();
            ret.put("base64", Base64.encodeToString(buf, Base64.NO_WRAP));
            ret.put("total", total);
            ret.put("read", buf.length);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("读取临时文件失败：" + msg(e));
        }
    }

    /** 删除临时文件 */
    @PluginMethod
    public void deleteTempFile(PluginCall call) {
        String name = call.getString("name", "");
        try {
            File file = tempFile(name);
            if (file.exists()) file.delete();
            call.resolve(new JSObject().put("ok", true));
        } catch (Exception e) {
            call.reject("删除临时文件失败：" + msg(e));
        }
    }

    /** 把临时文件保存到系统“下载/墨阅”目录（Android 10+ 用 MediaStore，无需存储权限） */
    @PluginMethod
    public void saveTempFile(PluginCall call) {
        String name = call.getString("name", "");
        String targetName = sanitizeName(call.getString("targetName", "inkreader.bin"));
        String mime = call.getString("mime", "application/octet-stream");
        File src = tempFile(name);
        if (!src.exists()) {
            call.reject("临时文件不存在");
            return;
        }
        try {
            String savedPath;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContentResolver resolver = getContext().getContentResolver();
                ContentValues values = new ContentValues();
                values.put(MediaStore.Downloads.DISPLAY_NAME, targetName);
                values.put(MediaStore.Downloads.MIME_TYPE, mime);
                values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/墨阅");
                values.put(MediaStore.Downloads.IS_PENDING, 1);
                Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                if (uri == null) throw new Exception("无法创建下载文件");
                try (InputStream is = new FileInputStream(src); OutputStream os = resolver.openOutputStream(uri)) {
                    if (os == null) throw new Exception("无法写入下载文件");
                    copyStream(is, os);
                }
                values.clear();
                values.put(MediaStore.Downloads.IS_PENDING, 0);
                resolver.update(uri, values, null, null);
                savedPath = Environment.DIRECTORY_DOWNLOADS + "/墨阅/" + targetName;
            } else {
                File dir = getContext().getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
                if (dir == null) dir = new File(getContext().getFilesDir(), "downloads");
                if (!dir.exists() && !dir.mkdirs()) throw new Exception("无法创建目录");
                File out = new File(dir, targetName);
                try (InputStream is = new FileInputStream(src); OutputStream os = new FileOutputStream(out)) {
                    copyStream(is, os);
                }
                savedPath = out.getAbsolutePath();
            }
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("path", savedPath);
            ret.put("name", targetName);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("保存失败：" + msg(e));
        }
    }

    /* ================= 原生 HTTP（WebDAV） ================= */
    /**
     * 参数：method, url, headers(对象), bodyFile(临时文件名，可选), bodyBase64(可选), saveTo(临时文件名，可选)
     * saveTo 存在时响应写入临时文件并返回 { status, contentType, size }；否则返回 { status, contentType, bodyBase64 }
     */
    @PluginMethod
    public void httpRequest(final PluginCall call) {
        final String method = call.getString("method", "GET").toUpperCase(Locale.ROOT);
        final String urlStr = call.getString("url", "");
        final String bodyFile = call.getString("bodyFile", "");
        final String bodyBase64 = call.getString("bodyBase64", "");
        final String saveTo = call.getString("saveTo", "");
        final JSObject headers = call.getObject("headers", new JSObject());
        new Thread(new Runnable() {
            @Override
            public void run() {
                HttpURLConnection conn = null;
                try {
                    URL url = new URL(urlStr);
                    conn = (HttpURLConnection) url.openConnection();
                    conn.setRequestMethod(method);
                    conn.setConnectTimeout(15000);
                    conn.setReadTimeout(180000);
                    conn.setInstanceFollowRedirects(true);
                    if (headers != null) {
                        Iterator<String> it = headers.keys();
                        while (it.hasNext()) {
                            String k = it.next();
                            if ("host".equalsIgnoreCase(k) || "content-length".equalsIgnoreCase(k)) continue;
                            String v = headers.optString(k, null);
                            if (v != null) conn.setRequestProperty(k, v);
                        }
                    }
                    if (!"GET".equals(method) && !"HEAD".equals(method)) {
                        File bf = (bodyFile != null && !bodyFile.isEmpty()) ? tempFile(bodyFile) : null;
                        if (bf != null && bf.exists()) {
                            conn.setDoOutput(true);
                            conn.setFixedLengthStreamingMode(bf.length());
                            try (InputStream is = new FileInputStream(bf); OutputStream os = conn.getOutputStream()) {
                                copyStream(is, os);
                            }
                        } else if (bodyBase64 != null && !bodyBase64.isEmpty()) {
                            byte[] data = Base64.decode(bodyBase64, Base64.DEFAULT);
                            conn.setDoOutput(true);
                            conn.setFixedLengthStreamingMode(data.length);
                            try (OutputStream os = conn.getOutputStream()) {
                                os.write(data);
                            }
                        }
                    }
                    int status = conn.getResponseCode();
                    InputStream is = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
                    JSObject ret = new JSObject();
                    ret.put("status", status);
                    ret.put("contentType", conn.getContentType() == null ? "" : conn.getContentType());
                    if (saveTo != null && !saveTo.isEmpty() && status >= 200 && status < 300) {
                        File out = tempFile(saveTo);
                        try (InputStream in = is; OutputStream os = new FileOutputStream(out, false)) {
                            if (in != null) copyStream(in, os);
                        } finally {
                            if (is != null) try { is.close(); } catch (Exception ignored) { /* ignore */ }
                        }
                        ret.put("size", out.length());
                        ret.put("savedTo", out.getAbsolutePath());
                    } else {
                        byte[] resp = readAll(is);
                        ret.put("bodyBase64", Base64.encodeToString(resp, Base64.NO_WRAP));
                    }
                    call.resolve(ret);
                } catch (Exception e) {
                    call.reject(msg(e));
                } finally {
                    if (conn != null) conn.disconnect();
                }
            }
        }).start();
    }

    /* ================= SAF 文件夹选择 ================= */
    @PluginMethod
    public void pickFolder(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
        startActivityForResult(call, intent, "folderPicked");
    }

    @ActivityCallback
    private void folderPicked(final PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null || result.getData().getData() == null) {
            JSObject ret = new JSObject();
            ret.put("canceled", true);
            ret.put("files", new JSArray());
            call.resolve(ret);
            return;
        }
        final Uri tree = result.getData().getData();
        try {
            getContext().getContentResolver().takePersistableUriPermission(tree, Intent.FLAG_GRANT_READ_URI_PERMISSION);
        } catch (Exception ignored) { /* 部分提供方不支持持久化授权 */ }
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    JSArray files = new JSArray();
                    String rootId = DocumentsContract.getTreeDocumentId(tree);
                    collectTree(tree, rootId, 0, files);
                    JSObject ret = new JSObject();
                    ret.put("canceled", false);
                    ret.put("files", files);
                    call.resolve(ret);
                } catch (Exception e) {
                    call.reject("读取文件夹失败：" + msg(e));
                }
            }
        }).start();
    }

    private void collectTree(Uri tree, String parentDocId, int depth, JSArray out) {
        if (depth > 6 || out.length() >= 300) return;
        Uri childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(tree, parentDocId);
        Cursor cursor = null;
        try {
            cursor = getContext().getContentResolver().query(
                childrenUri,
                new String[] {
                    DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                    DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                    DocumentsContract.Document.COLUMN_MIME_TYPE,
                    DocumentsContract.Document.COLUMN_SIZE
                },
                null, null, null
            );
            if (cursor == null) return;
            while (cursor.moveToNext() && out.length() < 300) {
                String docId = cursor.getString(0);
                String name = cursor.getString(1);
                String mime = cursor.getString(2);
                long size = cursor.isNull(3) ? 0 : cursor.getLong(3);
                if (name == null || name.startsWith(".")) continue;
                if (DocumentsContract.Document.MIME_TYPE_DIR.equals(mime)) {
                    collectTree(tree, docId, depth + 1, out);
                } else if (isBookName(name)) {
                    Uri docUri = DocumentsContract.buildDocumentUriUsingTree(tree, docId);
                    JSObject file = new JSObject();
                    file.put("name", name);
                    file.put("uri", docUri.toString());
                    file.put("size", size);
                    out.put(file);
                }
            }
        } catch (Exception ignored) {
            // 跳过无法读取的目录
        } finally {
            if (cursor != null) cursor.close();
        }
    }

    private boolean isBookName(String name) {
        String lower = name.toLowerCase(Locale.ROOT);
        if (lower.endsWith(".fb2.zip")) return true;
        for (String ext : BOOK_EXTS) {
            if (lower.endsWith(ext)) return true;
        }
        return false;
    }

    /* ================= 系统 TTS ================= */
    private void runOnUi(Runnable r) {
        Activity activity = getActivity();
        if (activity != null) activity.runOnUiThread(r);
        else r.run();
    }

    @PluginMethod
    public void ttsSpeak(final PluginCall call) {
        final String text = call.getString("text", "");
        final String lang = call.getString("lang", "zh-CN");
        final float rate = call.getFloat("rate", 1f);
        final String id = call.getString("id", "u");
        if (text == null || text.trim().isEmpty()) {
            call.reject("朗读内容为空");
            return;
        }
        runOnUi(new Runnable() {
            @Override
            public void run() {
                PendingSpeak p = new PendingSpeak();
                p.text = text;
                p.lang = lang;
                p.rate = rate;
                p.id = id;
                p.call = call;
                if (tts != null && ttsReady) {
                    speakNow(p);
                    return;
                }
                if (ttsFailed && tts != null) {
                    try { tts.shutdown(); } catch (Exception ignored) { /* ignore */ }
                    tts = null;
                    ttsFailed = false;
                    ttsReady = false;
                }
                pendingSpeak = p;
                ensureTts();
            }
        });
    }

    private void ensureTts() {
        if (tts != null) return;
        try {
            tts = new TextToSpeech(getContext(), new TextToSpeech.OnInitListener() {
                @Override
                public void onInit(int status) {
                    ttsReady = (status == TextToSpeech.SUCCESS);
                    if (ttsReady && tts != null) {
                        tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                            @Override
                            public void onStart(String utteranceId) {
                                emitTts(utteranceId, "start");
                            }

                            @Override
                            public void onDone(String utteranceId) {
                                emitTts(utteranceId, "done");
                            }

                            @Override
                            public void onError(String utteranceId) {
                                emitTts(utteranceId, "error");
                            }

                            @Override
                            public void onError(String utteranceId, int errorCode) {
                                emitTts(utteranceId, "error");
                            }
                        });
                    } else {
                        ttsFailed = true;
                    }
                    PendingSpeak p = pendingSpeak;
                    pendingSpeak = null;
                    if (p != null) {
                        if (ttsReady) {
                            speakNow(p);
                        } else if (p.call != null) {
                            p.call.reject("系统朗读引擎不可用，请在系统设置中安装或启用语音合成引擎");
                        }
                    }
                }
            });
        } catch (Exception e) {
            ttsFailed = true;
            PendingSpeak p = pendingSpeak;
            pendingSpeak = null;
            if (p != null && p.call != null) p.call.reject("初始化朗读引擎失败：" + msg(e));
        }
    }

    private void speakNow(PendingSpeak p) {
        try {
            Locale locale = parseLocale(p.lang);
            if (locale == null) locale = Locale.getDefault();
            int avail = tts.setLanguage(locale);
            if (avail == TextToSpeech.LANG_MISSING_DATA || avail == TextToSpeech.LANG_NOT_SUPPORTED) {
                tts.setLanguage(Locale.getDefault());
            }
            float rate = p.rate <= 0f ? 1f : Math.max(0.3f, Math.min(3.0f, p.rate));
            tts.setSpeechRate(rate);
            int res = tts.speak(p.text, TextToSpeech.QUEUE_FLUSH, null, p.id);
            if (res == TextToSpeech.ERROR) throw new Exception("朗读失败");
            if (p.call != null) p.call.resolve();
        } catch (Exception e) {
            if (p.call != null) p.call.reject(msg(e));
            else emitTts(p.id, "error");
        }
    }

    private Locale parseLocale(String lang) {
        if (lang == null || lang.trim().isEmpty()) return null;
        try {
            return Locale.forLanguageTag(lang.trim().replace('_', '-'));
        } catch (Exception e) {
            return null;
        }
    }

    private void emitTts(String id, String event) {
        JSObject data = new JSObject();
        data.put("id", id == null ? "" : id);
        data.put("event", event);
        notifyListeners("ttsEvent", data);
    }

    @PluginMethod
    public void ttsStop(PluginCall call) {
        try {
            if (tts != null) tts.stop();
            pendingSpeak = null;
            call.resolve();
        } catch (Exception e) {
            call.reject("停止朗读失败");
        }
    }

    /* ================= 系统打印 ================= */
    @PluginMethod
    public void printHtml(final PluginCall call) {
        final String html = call.getString("html", "");
        final String jobName = call.getString("jobName", "墨阅");
        final Activity activity = getActivity();
        if (activity == null) {
            call.reject("无法获取界面");
            return;
        }
        activity.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    releasePrintWebView();
                    final WebView wv = new WebView(activity);
                    printWebView = wv;
                    wv.setWebViewClient(new WebViewClient() {
                        private boolean printed = false;

                        @Override
                        public void onPageFinished(WebView view, String url) {
                            if (printed) return;
                            printed = true;
                            try {
                                PrintManager pm = (PrintManager) activity.getSystemService(Context.PRINT_SERVICE);
                                PrintDocumentAdapter adapter = view.createPrintDocumentAdapter(jobName);
                                pm.print(jobName, adapter, new PrintAttributes.Builder()
                                    .setMediaSize(PrintAttributes.MediaSize.ISO_A4)
                                    .build());
                                call.resolve();
                            } catch (Exception e) {
                                call.reject("打印失败：" + msg(e));
                            }
                        }
                    });
                    wv.setVisibility(View.INVISIBLE);
                    ViewGroup root = activity.findViewById(android.R.id.content);
                    root.addView(wv, new ViewGroup.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
                    wv.loadDataWithBaseURL(null, html, "text/html", "UTF-8", null);
                } catch (Exception e) {
                    call.reject("打印失败：" + msg(e));
                }
            }
        });
    }

    private void releasePrintWebView() {
        if (printWebView == null) return;
        try {
            ViewGroup parent = (ViewGroup) printWebView.getParent();
            if (parent != null) parent.removeView(printWebView);
        } catch (Exception ignored) { /* ignore */ }
        try { printWebView.destroy(); } catch (Exception ignored) { /* ignore */ }
        printWebView = null;
    }

    /* ================= 外部链接 ================= */
    @PluginMethod
    public void openExternal(final PluginCall call) {
        final String url = call.getString("url", "");
        if (url == null || url.trim().isEmpty()) {
            call.reject("链接为空");
            return;
        }
        final Activity activity = getActivity();
        if (activity == null) {
            call.reject("无法获取界面");
            return;
        }
        activity.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url.trim()));
                    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    activity.startActivity(intent);
                    call.resolve();
                } catch (Exception e) {
                    call.reject("无法打开链接：" + (e.getMessage() == null ? "未找到浏览器" : e.getMessage()));
                }
            }
        });
    }

    /* ================= 返回键：书架页由前端决定退出 ================= */
    @PluginMethod
    public void exitApp(PluginCall call) {
        final Activity activity = getActivity();
        if (activity == null) {
            call.reject("无法获取界面");
            return;
        }
        activity.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                activity.moveTaskToBack(true);
            }
        });
        call.resolve();
    }

    /* ================= 工具 ================= */
    private static String msg(Exception e) {
        return e.getMessage() == null ? "未知错误" : e.getMessage();
    }

    private static String sanitizeName(String name) {
        String n = name == null ? "" : name.trim();
        n = n.replaceAll("[\\\\/:*?\"<>|\\x00-\\x1F]", "_");
        if (n.isEmpty()) n = "inkreader.bin";
        return n;
    }

    private static void copyStream(InputStream is, OutputStream os) throws Exception {
        byte[] buf = new byte[64 * 1024];
        int n;
        while ((n = is.read(buf)) != -1) os.write(buf, 0, n);
        os.flush();
    }

    private static byte[] readAll(InputStream is) throws Exception {
        if (is == null) return new byte[0];
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = is.read(buf)) != -1) bos.write(buf, 0, n);
        return bos.toByteArray();
    }

    @PluginMethod
    public void setSelectionMenuSuppressed(PluginCall call) {
        MainActivity.selectionMenuSuppressed = Boolean.TRUE.equals(call.getBoolean("suppressed", false));
        call.resolve();
    }

    /** 使用随 APK 打包的 ML Kit 中文模型离线识别当前扫描页，不联网、不依赖 Google Play 服务。 */
    @PluginMethod
    public void recognizeText(PluginCall call) {
        String encoded = call.getString("imageBase64", "");
        if (encoded == null || encoded.isEmpty()) { call.reject("缺少待识别的页面图像"); return; }
        Bitmap bitmap = null;
        try {
            if (encoded.contains(",")) encoded = encoded.substring(encoded.indexOf(',') + 1);
            byte[] bytes = Base64.decode(encoded, Base64.DEFAULT);
            bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.length);
            if (bitmap == null) { call.reject("页面图像解码失败"); return; }
            final Bitmap pageBitmap = bitmap;
            TextRecognizer recognizer = TextRecognition.getClient(new ChineseTextRecognizerOptions.Builder().build());
            recognizer.process(InputImage.fromBitmap(pageBitmap, 0))
                .addOnSuccessListener(result -> {
                    try {
                        org.json.JSONArray lines = new org.json.JSONArray();
                        for (Text.TextBlock block : result.getTextBlocks()) {
                            for (Text.Line line : block.getLines()) {
                                Rect box = line.getBoundingBox();
                                JSObject item = new JSObject();
                                item.put("text", line.getText());
                                if (box != null) {
                                    item.put("left", box.left); item.put("top", box.top);
                                    item.put("right", box.right); item.put("bottom", box.bottom);
                                }
                                lines.put(item);
                            }
                        }
                        JSObject ret = new JSObject();
                        ret.put("text", result.getText());
                        ret.put("lines", lines);
                        call.resolve(ret);
                    } catch (Exception e) { call.reject("OCR 结果解析失败：" + msg(e)); }
                    finally { recognizer.close(); pageBitmap.recycle(); }
                })
                .addOnFailureListener(e -> {
                    recognizer.close(); pageBitmap.recycle();
                    call.reject("OCR 识别失败：" + msg(e));
                });
        } catch (Exception e) {
            if (bitmap != null && !bitmap.isRecycled()) bitmap.recycle();
            call.reject("OCR 启动失败：" + msg(e));
        }
    }

    @Override
    protected void handleOnDestroy() {
        releasePrintWebView();
        if (tts != null) {
            try { tts.stop(); tts.shutdown(); } catch (Exception ignored) { /* ignore */ }
            tts = null;
            ttsReady = false;
        }
        super.handleOnDestroy();
    }
}
