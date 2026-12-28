package com.xiaojunmaoi.xinqing;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Arrays;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

@CapacitorPlugin(name = "JournalSession")
public class JournalSessionPlugin extends Plugin {
    private static final String KEY_ALIAS = "xinqing-journal-session";
    private static final String VALUE = "session";
    private static final int IV_SIZE = 12;

    private SharedPreferences preferences() {
        return getContext().getSharedPreferences(KEY_ALIAS, Context.MODE_PRIVATE);
    }

    private SecretKey key() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (store.containsAlias(KEY_ALIAS)) {
            return (SecretKey) store.getKey(KEY_ALIAS, null);
        }
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(
            KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build());
        return generator.generateKey();
    }

    @PluginMethod
    public synchronized void read(PluginCall call) {
        String stored = preferences().getString(VALUE, null);
        JSObject result = new JSObject();
        if (stored != null) {
            try {
                byte[] bytes = Base64.decode(stored, Base64.NO_WRAP);
                Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                cipher.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, bytes, 0, IV_SIZE));
                result.put("value", new String(cipher.doFinal(bytes, IV_SIZE, bytes.length - IV_SIZE), StandardCharsets.UTF_8));
            } catch (Exception error) {
                call.reject("无法读出登录会话，请重新登录。");
                return;
            }
        }
        call.resolve(result);
    }

    @PluginMethod
    public synchronized void write(PluginCall call) {
        String value = call.getString("value");
        if (value == null) {
            call.reject("缺少登录会话。");
            return;
        }
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, key());
            byte[] iv = cipher.getIV();
            byte[] encrypted = cipher.doFinal(value.getBytes(StandardCharsets.UTF_8));
            byte[] bytes = Arrays.copyOf(iv, iv.length + encrypted.length);
            System.arraycopy(encrypted, 0, bytes, iv.length, encrypted.length);
            if (!preferences().edit().putString(VALUE, Base64.encodeToString(bytes, Base64.NO_WRAP)).commit()) {
                throw new IllegalStateException("Session storage write failed");
            }
            call.resolve();
        } catch (Exception error) {
            call.reject("无法保存登录会话，请重试。");
        }
    }

    @PluginMethod
    public synchronized void clear(PluginCall call) {
        if (preferences().edit().remove(VALUE).commit()) call.resolve();
        else call.reject("无法清除本机登录会话，请重试。");
    }
}
