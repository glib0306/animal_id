package org.abis.mobile;

import android.content.Context;
import android.graphics.drawable.GradientDrawable;

/** Colours used from code. Same values as res/values/styles.xml (green mobile theme). */
final class Ui {
    static final int INK = 0xFFE8F6F0;
    static final int MUTED = 0xFF8DB3A5;
    static final int PANEL = 0xFF0B231E;
    static final int FIELD = 0xFF071B17;
    static final int LINE = 0xFF1C4A3E;
    static final int ACCENT = 0xFF34D399;
    // Status colours, always shown together with a text label.
    static final int OK = 0xFF4FD468;
    static final int WARN = 0xFFFBB315;
    static final int SERIOUS = 0xFFF18A59;
    static final int BAD = 0xFFFF7B7C;

    private Ui() { }

    /** Status pill: text label plus colour, never colour alone. */
    static void pill(android.widget.TextView t, String label, int color) {
        t.setText(label);
        t.setTextColor(color);
        t.setBackground(card(t.getContext(), (color & 0x00FFFFFF) | 0x1F000000, color));
    }

    /** Rounded panel with a 1 dp border (result cards). */
    static GradientDrawable card(Context c, int fill, int stroke) {
        float dp = c.getResources().getDisplayMetrics().density;
        GradientDrawable d = new GradientDrawable();
        d.setColor(fill);
        d.setCornerRadius(12 * dp);
        d.setStroke(Math.max(1, (int) (1.5f * dp)), stroke);
        return d;
    }
}
