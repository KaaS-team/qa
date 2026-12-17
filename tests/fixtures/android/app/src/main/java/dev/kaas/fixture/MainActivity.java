package dev.kaas.fixture;

import android.app.Activity;
import android.os.Bundle;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

/** One screen: a button that swaps the label text. Plain framework views, no dependencies. */
public class MainActivity extends Activity {
    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        final TextView label = new TextView(this);
        label.setText("Hello KaaS");
        Button button = new Button(this);
        button.setText("Tap me");
        button.setOnClickListener(v -> label.setText("Tapped"));
        box.addView(label);
        box.addView(button);
        setContentView(box);
    }
}
