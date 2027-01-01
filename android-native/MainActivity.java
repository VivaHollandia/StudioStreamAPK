package com.studystream.app;

import android.content.Intent;
import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

import java.util.regex.Matcher;
import java.util.regex.Pattern;

public class MainActivity extends BridgeActivity {
    private static final Pattern FIRST_URL_PATTERN = Pattern.compile("https?://[^\\s\"'<>]+");

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Capacitor 7 requires local custom plugins to be registered BEFORE super.onCreate()
        registerPlugin(StudyStreamDownloaderPlugin.class);
        registerPlugin(StudyStreamLocalePlugin.class);
        registerPlugin(StudyStreamUpdaterPlugin.class);
        registerPlugin(StudyStreamOnPhoneStudioPlugin.class);
        super.onCreate(savedInstanceState);
        handleIncomingShareIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleIncomingShareIntent(intent);
    }

    private void handleIncomingShareIntent(Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();
        String type = intent.getType();
        if (Intent.ACTION_SEND.equals(action) && type != null && type.startsWith("text/")) {
            String sharedText = intent.getStringExtra(Intent.EXTRA_TEXT);
            if (sharedText == null || sharedText.trim().isEmpty()) {
                sharedText = intent.getStringExtra(Intent.EXTRA_SUBJECT);
            }
            String extracted = extractFirstHttpUrl(sharedText);
            if (extracted != null) {
                StudyStreamDownloaderPlugin.dispatchSharedUrl(extracted);
            }
        }
    }

    private String extractFirstHttpUrl(String rawText) {
        if (rawText == null || rawText.trim().isEmpty()) return null;
        Matcher matcher = FIRST_URL_PATTERN.matcher(rawText);
        if (!matcher.find()) return null;
        String url = matcher.group();
        while (url.endsWith(".") || url.endsWith(",") || url.endsWith(")") || url.endsWith("]")) {
            url = url.substring(0, url.length() - 1);
        }
        return (url.startsWith("https://") || url.startsWith("http://")) ? url : null;
    }
}
