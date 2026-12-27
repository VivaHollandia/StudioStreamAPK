export type SupportedLanguage = 'en' | 'ar' | 'nl' | 'fr' | 'de' | 'es' | 'tr';
export type LanguagePreference = 'auto' | SupportedLanguage;

export interface NativeAndroidLocaleInfo {
  languageTag: string;
  systemLanguageTag: string;
  source: 'system' | 'app_settings';
  supportsPerAppLanguage: boolean;
}

interface CapacitorPluginListenerHandle {
  remove: () => Promise<void> | void;
}

interface StudyStreamLocalePluginInterface {
  getLocale: () => Promise<NativeAndroidLocaleInfo>;
  setAppLocale?: (options: { languageTag: string }) => Promise<NativeAndroidLocaleInfo>;
  openAppLanguageSettings: () => Promise<{ opened: boolean; mode: 'app_locale' | 'app_details' }>;
  addListener?: (
    eventName: 'localeChanged',
    listenerFunc: (info: NativeAndroidLocaleInfo) => void
  ) => Promise<CapacitorPluginListenerHandle> | CapacitorPluginListenerHandle;
}

interface CapacitorGlobal {
  isNativePlatform?: () => boolean;
  getPlatform?: () => string;
  Plugins?: {
    StudyStreamLocale?: StudyStreamLocalePluginInterface;
  };
}

export const SUPPORTED_LANGUAGE_META: Array<{
  code: SupportedLanguage;
  nativeName: string;
  englishName: string;
  dir: 'ltr' | 'rtl';
}> = [
  { code: 'en', nativeName: 'English', englishName: 'English', dir: 'ltr' },
  { code: 'ar', nativeName: 'العربية', englishName: 'Arabic', dir: 'rtl' },
  { code: 'nl', nativeName: 'Nederlands', englishName: 'Dutch', dir: 'ltr' },
  { code: 'fr', nativeName: 'Français', englishName: 'French', dir: 'ltr' },
  { code: 'de', nativeName: 'Deutsch', englishName: 'German', dir: 'ltr' },
  { code: 'es', nativeName: 'Español', englishName: 'Spanish', dir: 'ltr' },
  { code: 'tr', nativeName: 'Türkçe', englishName: 'Turkish', dir: 'ltr' },
];

const SUPPORTED_SET = new Set<SupportedLanguage>(['en', 'ar', 'nl', 'fr', 'de', 'es', 'tr']);

/**
 * Normalizes any BCP-47 locale tag (e.g. "ar-EG", "nl_NL", "fr-BE", "tr-TR")
 * to one of StudyStream's supported language codes, defaulting cleanly to "en".
 */
export function resolveSupportedLanguage(rawTag?: string | null): SupportedLanguage {
  if (!rawTag || typeof rawTag !== 'string') return 'en';
  const cleaned = rawTag.trim().toLowerCase().replace(/_/g, '-');
  if (!cleaned) return 'en';
  const primary = cleaned.split('-')[0] as SupportedLanguage;
  return SUPPORTED_SET.has(primary) ? primary : 'en';
}

export function isRtlLanguage(lang: SupportedLanguage): boolean {
  return lang === 'ar';
}

export function detectBrowserLanguageTag(): string {
  if (typeof navigator === 'undefined') return 'en';
  if (Array.isArray(navigator.languages) && navigator.languages.length > 0) {
    for (const candidate of navigator.languages) {
      if (candidate && typeof candidate === 'string') {
        const primary = candidate.trim().toLowerCase().replace(/_/g, '-').split('-')[0] as SupportedLanguage;
        if (SUPPORTED_SET.has(primary)) return candidate;
      }
    }
    return navigator.languages[0] || navigator.language || 'en';
  }
  return navigator.language || 'en';
}

function getLocalePlugin(): StudyStreamLocalePluginInterface | null {
  if (typeof window === 'undefined') return null;
  const cap = (window as Window & { Capacitor?: CapacitorGlobal }).Capacitor;
  if (!cap?.Plugins?.StudyStreamLocale) return null;
  const platform = cap.getPlatform?.();
  if (platform && platform !== 'android') return null;
  if (typeof cap.isNativePlatform === 'function' && !cap.isNativePlatform()) return null;
  return cap.Plugins.StudyStreamLocale;
}

export function isNativeAndroidLocaleAvailable(): boolean {
  return getLocalePlugin() !== null;
}

export async function getNativeAndroidLocale(): Promise<NativeAndroidLocaleInfo | null> {
  const plugin = getLocalePlugin();
  if (!plugin) return null;
  try {
    const info = await plugin.getLocale();
    if (!info || typeof info.languageTag !== 'string') return null;
    return {
      languageTag: info.languageTag,
      systemLanguageTag: info.systemLanguageTag || info.languageTag,
      source: info.source === 'app_settings' ? 'app_settings' : 'system',
      supportsPerAppLanguage: Boolean(info.supportsPerAppLanguage),
    };
  } catch {
    return null;
  }
}

export async function setNativeAndroidAppLocale(
  pref: LanguagePreference
): Promise<NativeAndroidLocaleInfo | null> {
  const plugin = getLocalePlugin();
  if (!plugin?.setAppLocale) return null;
  try {
    const info = await plugin.setAppLocale({ languageTag: pref === 'auto' ? '' : pref });
    if (!info || typeof info.languageTag !== 'string') return null;
    return {
      languageTag: info.languageTag,
      systemLanguageTag: info.systemLanguageTag || info.languageTag,
      source: info.source === 'app_settings' ? 'app_settings' : 'system',
      supportsPerAppLanguage: Boolean(info.supportsPerAppLanguage),
    };
  } catch {
    return null;
  }
}

export async function openAndroidAppLanguageSettings(): Promise<{
  opened: boolean;
  mode: 'app_locale' | 'app_details' | 'unavailable';
}> {
  const plugin = getLocalePlugin();
  if (!plugin) return { opened: false, mode: 'unavailable' };
  try {
    const res = await plugin.openAppLanguageSettings();
    return {
      opened: Boolean(res?.opened),
      mode: res?.mode === 'app_locale' ? 'app_locale' : 'app_details',
    };
  } catch {
    return { opened: false, mode: 'unavailable' };
  }
}

export function subscribeNativeLocaleChange(
  onChange: (info: NativeAndroidLocaleInfo) => void
): () => void {
  const plugin = getLocalePlugin();
  if (!plugin?.addListener) return () => {};

  let active = true;
  let handle: CapacitorPluginListenerHandle | null = null;
  const maybePromise = plugin.addListener('localeChanged', (info) => {
    if (!active || !info?.languageTag) return;
    onChange({
      languageTag: info.languageTag,
      systemLanguageTag: info.systemLanguageTag || info.languageTag,
      source: info.source === 'app_settings' ? 'app_settings' : 'system',
      supportsPerAppLanguage: Boolean(info.supportsPerAppLanguage),
    });
  });

  Promise.resolve(maybePromise)
    .then((resolved) => {
      if (!active) {
        void resolved?.remove?.();
      } else {
        handle = resolved;
      }
    })
    .catch(() => {});

  return () => {
    active = false;
    void handle?.remove?.();
  };
}
