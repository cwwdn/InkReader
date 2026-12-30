package com.inkreader.mobile;

import android.os.Bundle;
import android.view.ActionMode;
import android.view.Menu;
import android.view.MenuInflater;
import android.view.View;
import android.webkit.ValueCallback;
import android.widget.PopupMenu;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    /** 仅当手指落在正文上或存在正文选区时由 JS 打开，编辑输入框的复制粘贴菜单保持系统行为。 */
    public static volatile boolean selectionMenuSuppressed = false;
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(InkNativePlugin.class);
        super.onCreate(savedInstanceState);
    }

    @Override
    public ActionMode onWindowStartingActionMode(ActionMode.Callback callback, int type) {
        if (selectionMenuSuppressed && type == ActionMode.TYPE_FLOATING && callback != null && getWindow() != null) {
            View decor = getWindow().getDecorView();
            if (decor != null) return new NoOpActionMode(decor, callback);
        }
        return super.onWindowStartingActionMode(callback, type);
    }

    /**
     * Chromium 会在长按、拖动手柄与重新聚焦时重新创建系统浮动菜单。
     * 返回一个不绘制任何 UI 的 ActionMode，保留 Chromium 的选区会话与手柄；
     * 返回 null 或调用 hide/finish 会让选区被清掉或菜单重新出现。
     */
    private static class NoOpActionMode extends ActionMode {
        private final View view;
        private final Callback callback;
        private final Menu menu;
        private boolean finished = false;
        NoOpActionMode(View view, Callback callback) {
            this.view = view;
            this.callback = callback;
            this.menu = new PopupMenu(view.getContext(), view).getMenu();
            setType(ActionMode.TYPE_FLOATING);
        }
        @Override public void setTitle(CharSequence title) {}
        @Override public void setTitle(int resId) {}
        @Override public void setSubtitle(CharSequence subtitle) {}
        @Override public void setSubtitle(int resId) {}
        @Override public void setCustomView(View view) {}
        @Override public void invalidate() {}
        @Override public void finish() {
            if (finished) return;
            finished = true;
            callback.onDestroyActionMode(this);
        }
        @Override public Menu getMenu() { return menu; }
        @Override public CharSequence getTitle() { return null; }
        @Override public CharSequence getSubtitle() { return null; }
        @Override public View getCustomView() { return null; }
        @Override public MenuInflater getMenuInflater() { return new MenuInflater(view.getContext()); }
    }

    /**
     * 系统返回键交给前端处理：依次收起版式面板 / 弹窗 / 抽屉 / 返回书架，
     * 最后在书架上退到后台。这里不调用 super，避免 WebView 直接 finish 掉 Activity。
     */
    @Override
    public void onBackPressed() {
        if (bridge == null || bridge.getWebView() == null) {
            super.onBackPressed();
            return;
        }
        bridge.getWebView().evaluateJavascript(
            "(function(){try{return !!(window.__inkAndroidBack && window.__inkAndroidBack());}catch(e){return false;}})()",
            (ValueCallback<String>) value -> { /* 前端已处理 */ });
    }
}
