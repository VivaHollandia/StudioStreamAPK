package com.studystream.app;

import android.app.LocaleManager;
import android.content.Context;
import android.content.Intent;
import android.content.res.Configuration;
import android.net.Uri;
import android.os.Build;
import android.os.LocaleList;
import android.provider.Settings;
import android.util.Log;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.Locale;

/**
 * Exposes Android system language and Android 13+ Per-App Language Preferences
 * (Settings -> Apps -> StudyStream -> Language) to the StudyStream web UI.
 * Kept completely separate from StudyStreamDownloaderPlugin so download logic stays untouched.
 */
@CapacitorPlugin(name = "StudyStreamLocale")
public class StudyStreamLocalePlugin extends Plugin {
    private static final String TAG = "StudyStreamLocale";
    private String lastEmittedTag = "";
    private String lastEmittedSource = "";

    @Override
    public void load() {
        super.load();
        JSObject info = readLocaleInfo(getContext());
        lastEmittedTag = info.getString("languageTag", "");
        lastEmittedSource = info.getString("source", "system");
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        JSObject info = readLocaleInfo(getContext());
        String currentTag = info.getString("languageTag", "");
        String currentSource = info.getString("source", "system");
        if (!currentTag.equals(lastEmittedTag) || !currentSource.equals(lastEmittedSource)) {
            lastEmittedTag = currentTag;
            lastEmittedSource = currentSource;
            notifyListeners("localeChanged", info, true);
        }
    }

    @PluginMethod
    public void getLocale(PluginCall call) {
        call.resolve(readLocaleInfo(getContext()));
    }

    @PluginMethod
    public void setAppLocale(PluginCall call) {
        String tag = call.getString("languageTag", "");
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            try {
                LocaleManager localeManager = getContext().getSystemService(LocaleManager.class);
                if (localeManager != null) {
                    if (tag == null || tag.trim().isEmpty() || "auto".equalsIgnoreCase(tag.trim())) {
                        localeManager.setApplicationLocales(LocaleList.getEmptyLocaleList());
                    } else {
                        localeManager.setApplicationLocales(LocaleList.forLanguageTags(tag.trim()));
                    }
                }
            } catch (Throwable err) {
                Log.w(TAG, "setApplicationLocales fallback: " + err.getMessage());
            }
        }
        JSObject info = readLocaleInfo(getContext());
        lastEmittedTag = info.getString("languageTag", "");
        lastEmittedSource = info.getString("source", "system");
        call.resolve(info);
    }

    @PluginMethod
    public void openAppLanguageSettings(PluginCall call) {
        Context context = getContext();
        String pkg = context.getPackageName();
        JSObject res = new JSObject();

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            try {
                Intent localeIntent = new Intent(Settings.ACTION_APP_LOCALE_SETTINGS);
                localeIntent.setData(Uri.fromParts("package", pkg, null));
                localeIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                context.startActivity(localeIntent);
                res.put("opened", true);
                res.put("mode", "app_locale");
                call.resolve(res);
                return;
            } catch (Throwable err) {
                Log.w(TAG, "ACTION_APP_LOCALE_SETTINGS unavailable, falling back to app details: " + err.getMessage());
            }
        }

        try {
            Intent detailsIntent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
            detailsIntent.setData(Uri.fromParts("package", pkg, null));
            detailsIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            context.startActivity(detailsIntent);
            res.put("opened", true);
            res.put("mode", "app_details");
            call.resolve(res);
        } catch (Throwable err) {
            call.reject("Could not open Android app settings: " + err.getMessage());
        }
    }

    private JSObject readLocaleInfo(Context context) {
        Locale systemLocale = getSystemLocale(context);
        String systemTag = systemLocale != null ? systemLocale.toLanguageTag() : Locale.getDefault().toLanguageTag();

        String activeTag = systemTag;
        String source = "system";

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            try {
                LocaleManager localeManager = context.getSystemService(LocaleManager.class);
                if (localeManager != null) {
                    LocaleList appLocales = localeManager.getApplicationLocales();
                    if (appLocales != null && !appLocales.isEmpty()) {
                        Locale chosen = appLocales.get(0);
                        if (chosen != null) {
                            activeTag = chosen.toLanguageTag();
                            source = "app_settings";
                        }
                    }
                }
            } catch (Throwable err) {
                Log.w(TAG, "LocaleManager lookup fallback: " + err.getMessage());
            }
        }

        JSObject out = new JSObject();
        out.put("languageTag", activeTag != null ? activeTag : "en");
        out.put("systemLanguageTag", systemTag != null ? systemTag : "en");
        out.put("source", source);
        out.put("supportsPerAppLanguage", Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU);
        return out;
    }

    private Locale getSystemLocale(Context context) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                LocaleManager localeManager = context.getSystemService(LocaleManager.class);
                if (localeManager != null) {
                    LocaleList sysList = localeManager.getSystemLocales();
                    if (sysList != null && !sysList.isEmpty()) {
                        return sysList.get(0);
                    }
                }
            }
            Configuration config = context.getResources().getConfiguration();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                LocaleList list = config.getLocales();
                if (list != null && !list.isEmpty()) {
                    return list.get(0);
                }
            }
        } catch (Throwable ignored) {
            // Fall through to Locale.getDefault()
        }
        return Locale.getDefault();
    }
}
