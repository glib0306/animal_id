package org.abis.mobile;

import android.content.Intent;
import android.os.Bundle;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.TextView;

import org.json.JSONObject;

/** Sign in to the ABIS server on the farm network. Handles the forced first-login password change. */
public class LoginActivity extends BaseActivity {
    private EditText server, username, password, newPw, newPw2;
    private TextView status;
    private Button signIn;
    private boolean changing;

    @Override
    protected boolean requiresLogin() { return false; }

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        if (Session.token(this) != null && !Session.user(this).optBoolean("must_change_password")) {
            startActivity(new Intent(this, MainActivity.class));
            finish();
            return;
        }
        setContentView(R.layout.activity_login);
        findViewById(R.id.hero).setClipToOutline(true);
        server = v(R.id.server);
        username = v(R.id.username);
        password = v(R.id.password);
        newPw = v(R.id.new_password);
        newPw2 = v(R.id.new_password2);
        status = v(R.id.status);
        signIn = v(R.id.sign_in);
        server.setText(Session.serverUrl(this));
        username.setText(Session.username(this));
        signIn.setOnClickListener(x -> submit());
    }

    private void submit() {
        status.setText("");
        final String url = normalise(server.getText().toString());
        final String user = username.getText().toString().trim();
        final String pw = password.getText().toString();
        if (url.isEmpty() || user.isEmpty() || pw.isEmpty()) {
            status.setText("Enter the server address, username and password.");
            return;
        }
        if (changing) {
            final String n1 = newPw.getText().toString();
            if (!n1.equals(newPw2.getText().toString())) {
                status.setText("The new passwords do not match.");
                return;
            }
            signIn.setEnabled(false);
            bg(() -> {
                ApiClient api = new ApiClient(url, Session.token(this));
                api.changePassword(pw, n1);
                return api.me();
            }, me -> {
                signIn.setEnabled(true);
                Session.setUser(this, me);
                password.setText(n1);
                openMain();
            });
            return;
        }
        signIn.setEnabled(false);
        signIn.setText("Signing in…");
        bg(() -> new ApiClient(url, null).login(user, pw), r -> {
            signIn.setEnabled(true);
            signIn.setText("Sign in");
            JSONObject u = r.optJSONObject("user");
            Session.save(this, url, user, r.optString("token"), u);
            if (u != null && u.optBoolean("must_change_password")) {
                changing = true;
                v(R.id.change_box).setVisibility(View.VISIBLE);
                signIn.setText("Save new password");
                newPw.requestFocus();
                return;
            }
            openMain();
        });
    }

    @Override
    protected void onError(Exception e) {
        signIn.setEnabled(true);
        signIn.setText(changing ? "Save new password" : "Sign in");
        status.setText(e.getMessage());
    }

    private void openMain() {
        startActivity(new Intent(this, MainActivity.class));
        finish();
    }

    /** Accepts "192.168.1.10", "192.168.1.10:8420" or a full URL. */
    static String normalise(String s) {
        s = s.trim();
        if (s.isEmpty()) return s;
        if (!s.startsWith("http://") && !s.startsWith("https://")) s = "http://" + s;
        String rest = s.substring(s.indexOf("//") + 2);
        if (!rest.contains(":") && !rest.contains("/")) s = s + ":8420";
        while (s.endsWith("/")) s = s.substring(0, s.length() - 1);
        return s;
    }
}
