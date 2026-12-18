package org.abis.mobile;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.RectF;
import android.util.AttributeSet;
import android.view.View;

/** Ring chart (mockup "By Species") with a total in the middle. Every slice also has a legend row with its number. */
public class DonutView extends View {
    private int[] values = new int[0];
    private int[] colors = new int[0];
    private String big = "", small = "";
    private final Paint ring = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint text = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final RectF box = new RectF();

    public DonutView(Context c) { this(c, null); }

    public DonutView(Context c, AttributeSet a) {
        super(c, a);
        ring.setStyle(Paint.Style.STROKE);
        ring.setStrokeCap(Paint.Cap.BUTT);
        text.setTextAlign(Paint.Align.CENTER);
        text.setColor(0xFFFFFFFF);
    }

    public void setData(int[] values, int[] colors, String big, String small) {
        this.values = values;
        this.colors = colors;
        this.big = big;
        this.small = small;
        setContentDescription(big + " " + small);
        invalidate();
    }

    @Override
    protected void onDraw(Canvas c) {
        float d = getResources().getDisplayMetrics().density;
        float size = Math.min(getWidth(), getHeight());
        float stroke = size * 0.13f;
        float pad = stroke / 2 + 2 * d;
        float left = (getWidth() - size) / 2, top = (getHeight() - size) / 2;
        box.set(left + pad, top + pad, left + size - pad, top + size - pad);
        ring.setStrokeWidth(stroke);
        int total = 0;
        for (int v : values) total += v;
        if (total == 0) {
            ring.setColor(0xFF1C4A3E);
            c.drawArc(box, 0, 360, false, ring);
        } else {
            float start = -90;
            for (int i = 0; i < values.length; i++) {
                if (values[i] == 0) continue;
                float sweep = 360f * values[i] / total;
                ring.setColor(colors[i % colors.length]);
                // a small gap between slices, as in the mockup
                c.drawArc(box, start, Math.max(sweep - (values.length > 1 ? 1.5f : 0), 0.5f), false, ring);
                start += sweep;
            }
        }
        text.setTextSize(size * 0.17f);
        text.setFakeBoldText(true);
        c.drawText(big, getWidth() / 2f, getHeight() / 2f + size * 0.02f, text);
        text.setTextSize(size * 0.085f);
        text.setFakeBoldText(false);
        c.drawText(small, getWidth() / 2f, getHeight() / 2f + size * 0.15f, text);
    }
}
