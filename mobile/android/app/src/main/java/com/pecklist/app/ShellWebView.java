package com.pecklist.app;

import android.content.Context;
import android.util.AttributeSet;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputConnection;
import com.getcapacitor.CapacitorWebView;

/**
 * The app's WebView: Capacitor's, whose fields also take pictures from the keyboard
 * ({@link KeyboardContent}). It takes the place of Capacitor's in the activity's layout
 * (res/layout/capacitor_bridge_layout_main.xml overrides the library's).
 */
public class ShellWebView extends CapacitorWebView {

    public ShellWebView(Context context, AttributeSet attrs) {
        super(context, attrs);
    }

    @Override
    public InputConnection onCreateInputConnection(EditorInfo outAttrs) {
        return KeyboardContent.wrap(this, super.onCreateInputConnection(outAttrs), outAttrs);
    }
}
