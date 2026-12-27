import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import {
  detectBrowserLanguageTag,
  getNativeAndroidLocale,
  isNativeAndroidLocaleAvailable,
  isRtlLanguage,
  openAndroidAppLanguageSettings,
  resolveSupportedLanguage,
  setNativeAndroidAppLocale,
  subscribeNativeLocaleChange,
  SUPPORTED_LANGUAGE_META,
  type LanguagePreference,
  type NativeAndroidLocaleInfo,
  type SupportedLanguage,
} from './native-android-locale';

const STORAGE_KEY = 'studystream_language_preference';

export interface TranslationDict {
  // Navigation
  navOverview: string;
  navDownloader: string;
  navConverter: string;
  navDocs: string;
  navTrim: string;
  navCourses: string;
  navSearch: string;
  navQueue: string;
  navSettings: string;
  navMenu: string;
  // Shell & Common
  localStorage: string;
  localWorkspace: string;
  signInSignUp: string;
  lightMode: string;
  darkMode: string;
  keyboardShortcuts: string;
  toggleThemeShortcut: string;
  openShortcuts: string;
  close: string;
  cancel: string;
  // Header quick download button (Android APK)
  phoneDownloadShort: string;
  // On-phone downloader modal (multi-platform)
  onPhoneTitle: string;
  onPhoneSubtitle: string;
  onPhonePlatformsBadge: string;
  onPhoneUrlLabel: string;
  onPhoneUrlPlaceholder: string;
  onPhoneInvalidUrl: string;
  onPhoneVideoMode: string;
  onPhoneAudioMode: string;
  onPhoneQuality: string;
  onPhoneFormat: string;
  onPhonePlaylistCheckbox: string;
  onPhoneSaving: string;
  onPhoneStarting: string;
  onPhoneDownloading: string;
  onPhoneKeepOpen: string;
  onPhoneCancelDownload: string;
  onPhoneDownloadAction: string;
  onPhoneSavedTo: string;
  onPhoneDownloadBtn: string;
  onPhoneSaveCloudBtn: string;
  // Downloader View key labels
  downloaderTitle: string;
  downloaderSubtitle: string;
  tabSingleVideo: string;
  tabPlaylist: string;
  tabMusicMode: string;
  analyzeLink: string;
  analyzePlaylist: string;
  analyzingLink: string;
  analyzingPlaylist: string;
  worksWith: string;
  andMoreSites: string;
  // Overview key labels
  overviewTitle: string;
  overviewSubtitle: string;
  newDownload: string;
  quickStartGuide: string;
  // Landing page key labels
  openStudio: string;
  landingCta: string;
  landingPlaceholder: string;
  // Settings Language Card
  settingsTitle: string;
  settingsSubtitle: string;
  languageSectionTitle: string;
  languageSectionDesc: string;
  languageFollowSystem: string;
  languageCurrentLabel: string;
  languageSourcePhoneApp: string;
  languageSourceSystem: string;
  languageSourceManual: string;
  languageOpenPhoneSettings: string;
  languagePhoneSettingsHint: string;
  languageManualLabel: string;
  languageChangedToast: string;
  languageSettingsOpenedToast: string;
  // GitHub Releases Auto-Update
  updateSectionTitle: string;
  updateSectionDesc: string;
  updateAvailableTitle: string;
  updateCheckBtn: string;
  updateCheckingBtn: string;
  updateNowBtn: string;
  updateDownloading: string;
  updateUpToDate: string;
}

const TRANSLATIONS: Record<SupportedLanguage, TranslationDict> = {
  en: {
    navOverview: 'Overview',
    navDownloader: 'Downloader',
    navConverter: 'Converter',
    navDocs: 'Docs & Images',
    navTrim: 'Trim & Split',
    navCourses: 'Course Library',
    navSearch: 'Course Search',
    navQueue: 'Queue & History',
    navSettings: 'Settings',
    navMenu: 'Menu',
    localStorage: 'Local Storage',
    localWorkspace: 'Local Workspace',
    signInSignUp: 'Sign In / Sign Up',
    lightMode: 'Light',
    darkMode: 'Dark',
    keyboardShortcuts: 'Keyboard Shortcuts',
    toggleThemeShortcut: 'Toggle Dark / Light Theme',
    openShortcuts: 'Open Shortcuts',
    close: 'Close',
    cancel: 'Cancel',
    phoneDownloadShort: 'Download',
    onPhoneTitle: 'Download Directly on Phone',
    onPhoneSubtitle:
      'Uses your phone connection directly (no cookies.txt or PC needed). Saves to Download/StudyStream.',
    onPhonePlatformsBadge:
      'Supports YouTube, TikTok, Instagram, Facebook, Snapchat, Vimeo, X, Reddit & 1,000+ platforms',
    onPhoneUrlLabel: 'Video or Social Media URL',
    onPhoneUrlPlaceholder: 'Paste YouTube, TikTok, Instagram, Facebook, Snapchat link or Share here',
    onPhoneInvalidUrl: 'Paste a valid video URL starting with https://',
    onPhoneVideoMode: 'Video (MP4)',
    onPhoneAudioMode: 'Audio (MP3 / M4A)',
    onPhoneQuality: 'Quality:',
    onPhoneFormat: 'Format:',
    onPhonePlaylistCheckbox: 'Download entire playlist on phone (keep app open while running)',
    onPhoneSaving: 'Saving to Download/StudyStream...',
    onPhoneStarting: 'Starting download engine...',
    onPhoneDownloading: 'Downloading on phone...',
    onPhoneKeepOpen: 'Keep StudyStream open until the download finishes.',
    onPhoneCancelDownload: 'Cancel Download',
    onPhoneDownloadAction: 'Download',
    onPhoneSavedTo: 'Saved to Download/StudyStream',
    onPhoneDownloadBtn: 'Download on Phone (No Cookies)',
    onPhoneSaveCloudBtn: 'Save to Cloud Library',
    downloaderTitle: 'Video, Playlist & Social Media Downloader',
    downloaderSubtitle:
      'Paste any link from YouTube, TikTok, Instagram, Facebook, Snapchat, Vimeo, X, or 1,000+ supported sites.',
    tabSingleVideo: 'Single Video',
    tabPlaylist: 'Playlist',
    tabMusicMode: 'Music / Audio',
    analyzeLink: 'Analyze Link',
    analyzePlaylist: 'Analyze Playlist',
    analyzingLink: 'Analyzing Link...',
    analyzingPlaylist: 'Analyzing Playlist...',
    worksWith: 'Works with:',
    andMoreSites: 'and 1,000+ more sites',
    overviewTitle: 'Studio Overview',
    overviewSubtitle:
      'Manage lectures, media conversions, chapter splits, and course progress from one workspace.',
    newDownload: 'New Download',
    quickStartGuide: 'Quick Start Guide',
    openStudio: 'Open Studio',
    landingCta: 'Launch Studio',
    landingPlaceholder: 'Paste YouTube, TikTok, Instagram, Facebook, or Snapchat link...',
    settingsTitle: 'Settings, Compliance & Storage',
    settingsSubtitle:
      'Configure app language, review responsible-use policies, set default media quality, and manage local storage.',
    languageSectionTitle: 'App Language',
    languageSectionDesc:
      'StudyStream automatically follows your phone system language. On Android 13+, you can also set a dedicated app language in Phone Settings → Apps → StudyStream → Language.',
    languageFollowSystem: 'Follow Phone / System Language (Automatic)',
    languageCurrentLabel: 'Active Language',
    languageSourcePhoneApp: 'Android App Language Settings',
    languageSourceSystem: 'Phone / System Language',
    languageSourceManual: 'In-App Selection',
    languageOpenPhoneSettings: 'Open Phone App Language Settings',
    languagePhoneSettingsHint: 'Path: Settings → Apps → StudyStream → Language',
    languageManualLabel: 'Preferred Language',
    languageChangedToast: 'App language updated.',
    languageSettingsOpenedToast: 'Opened Android App Language Settings.',
    updateSectionTitle: 'App Updates (GitHub Releases)',
    updateSectionDesc:
      'StudyStream checks your GitHub Releases for new Android APK builds and installs updates directly on your phone.',
    updateAvailableTitle: 'New StudyStream update available',
    updateCheckBtn: 'Check for Updates',
    updateCheckingBtn: 'Checking...',
    updateNowBtn: 'Update Now',
    updateDownloading: 'Downloading APK update...',
    updateUpToDate: 'You are on the latest version.',
  },
  ar: {
    navOverview: 'نظرة عامة',
    navDownloader: 'التنزيل',
    navConverter: 'المحول',
    navDocs: 'المستندات والصور',
    navTrim: 'القص والتقسيم',
    navCourses: 'مكتبة الدورات',
    navSearch: 'بحث الدورات',
    navQueue: 'القائمة والسجل',
    navSettings: 'الإعدادات',
    navMenu: 'المزيد',
    localStorage: 'التخزين المحلي',
    localWorkspace: 'مساحة العمل المحلية',
    signInSignUp: 'تسجيل الدخول / إنشاء حساب',
    lightMode: 'فاتح',
    darkMode: 'داكن',
    keyboardShortcuts: 'اختصارات لوحة المفاتيح',
    toggleThemeShortcut: 'تبديل الوضع الداكن / الفاتح',
    openShortcuts: 'فتح الاختصارات',
    close: 'إغلاق',
    cancel: 'إلغاء',
    phoneDownloadShort: 'تنزيل',
    onPhoneTitle: 'التنزيل مباشرة على الهاتف',
    onPhoneSubtitle:
      'يستخدم اتصال هاتفك مباشرة (بدون ملف cookies أو كمبيوتر). يتم الحفظ في Download/StudyStream.',
    onPhonePlatformsBadge:
      'يدعم يوتيوب وتيك توك وإنستغرام وفيسبوك وسناب شات وفيميو وX وريديت وأكثر من 1000 منصة',
    onPhoneUrlLabel: 'رابط الفيديو أو وسائل التواصل الاجتماعي',
    onPhoneUrlPlaceholder: 'الصق رابط يوتيوب أو تيك توك أو إنستغرام أو فيسبوك أو سناب شات أو شاركه هنا',
    onPhoneInvalidUrl: 'يرجى لصق رابط فيديو صالح يبدأ بـ https://',
    onPhoneVideoMode: 'فيديو (MP4)',
    onPhoneAudioMode: 'صوت (MP3 / M4A)',
    onPhoneQuality: 'الجودة:',
    onPhoneFormat: 'الصيغة:',
    onPhonePlaylistCheckbox: 'تنزيل قائمة التشغيل بالكامل على الهاتف (أبقِ التطبيق مفتوحاً أثناء التنزيل)',
    onPhoneSaving: 'جارٍ الحفظ في Download/StudyStream...',
    onPhoneStarting: 'جارٍ تشغيل محرك التنزيل...',
    onPhoneDownloading: 'جارٍ التنزيل على الهاتف...',
    onPhoneKeepOpen: 'أبقِ StudyStream مفتوحاً حتى يكتمل التنزيل.',
    onPhoneCancelDownload: 'إلغاء التنزيل',
    onPhoneDownloadAction: 'تنزيل',
    onPhoneSavedTo: 'تم الحفظ في Download/StudyStream',
    onPhoneDownloadBtn: 'تنزيل على الهاتف (بدون كوكيز)',
    onPhoneSaveCloudBtn: 'حفظ في المكتبة السحابية',
    downloaderTitle: 'تنزيل الفيديوهات وقوائم التشغيل ووسائل التواصل',
    downloaderSubtitle:
      'الصق أي رابط من يوتيوب أو تيك توك أو إنستغرام أو فيسبوك أو سناب شات أو فيميو أو أكثر من 1000 موقع.',
    tabSingleVideo: 'فيديو واحد',
    tabPlaylist: 'قائمة تشغيل',
    tabMusicMode: 'موسيقى / صوت',
    analyzeLink: 'تحليل الرابط',
    analyzePlaylist: 'تحليل القائمة',
    analyzingLink: 'جارٍ التحليل...',
    analyzingPlaylist: 'جارٍ تحليل القائمة...',
    worksWith: 'يعمل مع:',
    andMoreSites: 'وأكثر من 1000 موقع آخر',
    overviewTitle: 'نظرة عامة على الاستوديو',
    overviewSubtitle: 'أدر المحاضرات وتحويل الوسائط وتقسيم الفصول وتقدم الدورات من مكان واحد.',
    newDownload: 'تنزيل جديد',
    quickStartGuide: 'دليل البدء السريع',
    openStudio: 'فتح الاستوديو',
    landingCta: 'تشغيل الاستوديو',
    landingPlaceholder: 'الصق رابط يوتيوب أو تيك توك أو إنستغرام أو فيسبوك أو سناب شات...',
    settingsTitle: 'الإعدادات واللغة والتخزين',
    settingsSubtitle: 'اضبط لغة التطبيق وجودة الوسائط الافتراضية وأدر مساحة التخزين المحلية.',
    languageSectionTitle: 'لغة التطبيق',
    languageSectionDesc:
      'يكتشف StudyStream لغة نظام هاتفك تلقائياً ويطبقها. على Android 13 والأحدث يمكنك أيضاً تغيير اللغة من إعدادات الهاتف ← التطبيقات ← StudyStream ← اللغة.',
    languageFollowSystem: 'اتباع لغة نظام الهاتف (تلقائي)',
    languageCurrentLabel: 'اللغة النشطة',
    languageSourcePhoneApp: 'إعدادات لغة التطبيق في أندرويد',
    languageSourceSystem: 'لغة نظام الهاتف',
    languageSourceManual: 'اختيار يدوي داخل التطبيق',
    languageOpenPhoneSettings: 'فتح إعدادات لغة التطبيق في الهاتف',
    languagePhoneSettingsHint: 'المسار: الإعدادات ← التطبيقات ← StudyStream ← اللغة',
    languageManualLabel: 'اللغة المفضلة',
    languageChangedToast: 'تم تحديث لغة التطبيق.',
    languageSettingsOpenedToast: 'تم فتح إعدادات لغة التطبيق في أندرويد.',
    updateSectionTitle: 'تحديثات التطبيق (GitHub Releases)',
    updateSectionDesc:
      'يتحقق StudyStream من إصدارات GitHub لتنزيل وتثبيت أحدث نسخة APK مباشرة على هاتفك.',
    updateAvailableTitle: 'يتوفر تحديث جديد لتطبيق StudyStream',
    updateCheckBtn: 'التحقق من التحديثات',
    updateCheckingBtn: 'جارٍ التحقق...',
    updateNowBtn: 'تحديث الآن',
    updateDownloading: 'جارٍ تنزيل التحديث...',
    updateUpToDate: 'أنت تستخدم أحدث إصدار.',
  },
  nl: {
    navOverview: 'Overzicht',
    navDownloader: 'Downloader',
    navConverter: 'Converter',
    navDocs: 'Documenten & Foto’s',
    navTrim: 'Knippen & Splitsen',
    navCourses: 'Cursusbibliotheek',
    navSearch: 'Cursussen zoeken',
    navQueue: 'Wachtrij & Geschiedenis',
    navSettings: 'Instellingen',
    navMenu: 'Menu',
    localStorage: 'Lokale opslag',
    localWorkspace: 'Lokale werkruimte',
    signInSignUp: 'Inloggen / Aanmelden',
    lightMode: 'Licht',
    darkMode: 'Donker',
    keyboardShortcuts: 'Sneltoetsen',
    toggleThemeShortcut: 'Donker / licht thema wisselen',
    openShortcuts: 'Sneltoetsen openen',
    close: 'Sluiten',
    cancel: 'Annuleren',
    phoneDownloadShort: 'Download',
    onPhoneTitle: 'Direct downloaden op telefoon',
    onPhoneSubtitle:
      'Gebruikt direct je telefoonverbinding (geen cookies.txt of pc nodig). Opslaan in Download/StudyStream.',
    onPhonePlatformsBadge:
      'Ondersteunt YouTube, TikTok, Instagram, Facebook, Snapchat, Vimeo, X, Reddit en 1.000+ platforms',
    onPhoneUrlLabel: 'Video- of socialmedia-URL',
    onPhoneUrlPlaceholder: 'Plak een YouTube-, TikTok-, Instagram-, Facebook- of Snapchat-link',
    onPhoneInvalidUrl: 'Plak een geldige video-URL die begint met https://',
    onPhoneVideoMode: 'Video (MP4)',
    onPhoneAudioMode: 'Audio (MP3 / M4A)',
    onPhoneQuality: 'Kwaliteit:',
    onPhoneFormat: 'Formaat:',
    onPhonePlaylistCheckbox: 'Hele afspeellijst downloaden op telefoon (houd app open)',
    onPhoneSaving: 'Opslaan in Download/StudyStream...',
    onPhoneStarting: 'Downloadengine starten...',
    onPhoneDownloading: 'Downloaden op telefoon...',
    onPhoneKeepOpen: 'Houd StudyStream open tot de download klaar is.',
    onPhoneCancelDownload: 'Download annuleren',
    onPhoneDownloadAction: 'Downloaden',
    onPhoneSavedTo: 'Opgeslagen in Download/StudyStream',
    onPhoneDownloadBtn: 'Downloaden op telefoon (Geen cookies)',
    onPhoneSaveCloudBtn: 'Opslaan in cloudbibliotheek',
    downloaderTitle: 'Video-, Afspeellijst- & Socialmedia-downloader',
    downloaderSubtitle:
      'Plak een link van YouTube, TikTok, Instagram, Facebook, Snapchat, Vimeo, X of 1.000+ sites.',
    tabSingleVideo: 'Enkele video',
    tabPlaylist: 'Afspeellijst',
    tabMusicMode: 'Muziek / Audio',
    analyzeLink: 'Link analyseren',
    analyzePlaylist: 'Afspeellijst analyseren',
    analyzingLink: 'Link analyseren...',
    analyzingPlaylist: 'Afspeellijst analyseren...',
    worksWith: 'Werkt met:',
    andMoreSites: 'en 1.000+ andere sites',
    overviewTitle: 'Studio-overzicht',
    overviewSubtitle: 'Beheer colleges, mediaconversies, hoofdstukken en cursusvoortgang op één plek.',
    newDownload: 'Nieuwe download',
    quickStartGuide: 'Snelstartgids',
    openStudio: 'Studio openen',
    landingCta: 'Studio starten',
    landingPlaceholder: 'Plak een YouTube-, TikTok-, Instagram-, Facebook- of Snapchat-link...',
    settingsTitle: 'Instellingen, Taal & Opslag',
    settingsSubtitle: 'Stel de app-taal, standaard mediakwaliteit en lokale opslag in.',
    languageSectionTitle: 'App-taal',
    languageSectionDesc:
      'StudyStream volgt automatisch de systeemtaal van je telefoon. Op Android 13+ kun je de taal ook apart instellen via Instellingen → Apps → StudyStream → Taal.',
    languageFollowSystem: 'Telefoon- / systeemtaal volgen (Automatisch)',
    languageCurrentLabel: 'Actieve taal',
    languageSourcePhoneApp: 'Android App-taalinstellingen',
    languageSourceSystem: 'Telefoon- / systeemtaal',
    languageSourceManual: 'Handmatige keuze in app',
    languageOpenPhoneSettings: 'Telefoon App-taalinstellingen openen',
    languagePhoneSettingsHint: 'Pad: Instellingen → Apps → StudyStream → Taal',
    languageManualLabel: 'Voorkeurstaal',
    languageChangedToast: 'App-taal bijgewerkt.',
    languageSettingsOpenedToast: 'Android App-taalinstellingen geopend.',
    updateSectionTitle: 'App-updates (GitHub Releases)',
    updateSectionDesc:
      'StudyStream controleert GitHub Releases op nieuwe Android APK-versies en installeert updates direct op je telefoon.',
    updateAvailableTitle: 'Nieuwe StudyStream-update beschikbaar',
    updateCheckBtn: 'Controleren op updates',
    updateCheckingBtn: 'Controleren...',
    updateNowBtn: 'Nu updaten',
    updateDownloading: 'APK-update downloaden...',
    updateUpToDate: 'Je gebruikt de nieuwste versie.',
  },
  fr: {
    navOverview: 'Aperçu',
    navDownloader: 'Téléchargeur',
    navConverter: 'Convertisseur',
    navDocs: 'Docs & Images',
    navTrim: 'Couper & Diviser',
    navCourses: 'Bibliothèque',
    navSearch: 'Rechercher',
    navQueue: 'File & Historique',
    navSettings: 'Paramètres',
    navMenu: 'Menu',
    localStorage: 'Stockage local',
    localWorkspace: 'Espace local',
    signInSignUp: 'Connexion / Inscription',
    lightMode: 'Clair',
    darkMode: 'Sombre',
    keyboardShortcuts: 'Raccourcis clavier',
    toggleThemeShortcut: 'Basculer thème sombre / clair',
    openShortcuts: 'Afficher les raccourcis',
    close: 'Fermer',
    cancel: 'Annuler',
    phoneDownloadShort: 'Télécharger',
    onPhoneTitle: 'Télécharger sur le téléphone',
    onPhoneSubtitle:
      'Utilise directement la connexion du téléphone (sans cookies.txt ni PC). Enregistré dans Download/StudyStream.',
    onPhonePlatformsBadge:
      'Prend en charge YouTube, TikTok, Instagram, Facebook, Snapchat, Vimeo, X, Reddit et 1 000+ sites',
    onPhoneUrlLabel: 'Lien vidéo ou réseau social',
    onPhoneUrlPlaceholder: 'Collez un lien YouTube, TikTok, Instagram, Facebook ou Snapchat',
    onPhoneInvalidUrl: 'Collez une URL vidéo valide commençant par https://',
    onPhoneVideoMode: 'Vidéo (MP4)',
    onPhoneAudioMode: 'Audio (MP3 / M4A)',
    onPhoneQuality: 'Qualité :',
    onPhoneFormat: 'Format :',
    onPhonePlaylistCheckbox: 'Télécharger toute la playlist sur le téléphone',
    onPhoneSaving: 'Enregistrement dans Download/StudyStream...',
    onPhoneStarting: 'Démarrage du moteur...',
    onPhoneDownloading: 'Téléchargement sur le téléphone...',
    onPhoneKeepOpen: 'Gardez StudyStream ouvert pendant le téléchargement.',
    onPhoneCancelDownload: 'Annuler le téléchargement',
    onPhoneDownloadAction: 'Télécharger',
    onPhoneSavedTo: 'Enregistré dans Download/StudyStream',
    onPhoneDownloadBtn: 'Télécharger sur le téléphone (Sans cookies)',
    onPhoneSaveCloudBtn: 'Enregistrer dans le cloud',
    downloaderTitle: 'Téléchargeur Vidéo, Playlist & Réseaux Sociaux',
    downloaderSubtitle:
      'Collez un lien YouTube, TikTok, Instagram, Facebook, Snapchat, Vimeo, X ou 1 000+ plateformes.',
    tabSingleVideo: 'Vidéo unique',
    tabPlaylist: 'Playlist',
    tabMusicMode: 'Musique / Audio',
    analyzeLink: 'Analyser le lien',
    analyzePlaylist: 'Analyser la playlist',
    analyzingLink: 'Analyse en cours...',
    analyzingPlaylist: 'Analyse de la playlist...',
    worksWith: 'Compatible avec :',
    andMoreSites: 'et plus de 1 000 sites',
    overviewTitle: 'Aperçu du Studio',
    overviewSubtitle: 'Gérez vos cours, conversions, découpages et progressions au même endroit.',
    newDownload: 'Nouveau téléchargement',
    quickStartGuide: 'Guide de démarrage',
    openStudio: 'Ouvrir le Studio',
    landingCta: 'Lancer le Studio',
    landingPlaceholder: 'Collez un lien YouTube, TikTok, Instagram, Facebook ou Snapchat...',
    settingsTitle: 'Paramètres, Langue & Stockage',
    settingsSubtitle: 'Configurez la langue de l’application, la qualité par défaut et le stockage.',
    languageSectionTitle: 'Langue de l’application',
    languageSectionDesc:
      'StudyStream suit automatiquement la langue du téléphone. Sur Android 13+, vous pouvez aussi choisir une langue dans Paramètres → Applications → StudyStream → Langue.',
    languageFollowSystem: 'Suivre la langue du système (Automatique)',
    languageCurrentLabel: 'Langue active',
    languageSourcePhoneApp: 'Paramètres d’application Android',
    languageSourceSystem: 'Langue du système',
    languageSourceManual: 'Choix dans l’application',
    languageOpenPhoneSettings: 'Ouvrir les paramètres de langue Android',
    languagePhoneSettingsHint: 'Chemin : Paramètres → Applications → StudyStream → Langue',
    languageManualLabel: 'Langue préférée',
    languageChangedToast: 'Langue de l’application mise à jour.',
    languageSettingsOpenedToast: 'Paramètres de langue Android ouverts.',
    updateSectionTitle: 'Mises à jour (GitHub Releases)',
    updateSectionDesc:
      'StudyStream vérifie vos GitHub Releases pour télécharger et installer les nouvelles versions APK directement sur Android.',
    updateAvailableTitle: 'Nouvelle mise à jour StudyStream disponible',
    updateCheckBtn: 'Vérifier les mises à jour',
    updateCheckingBtn: 'Vérification...',
    updateNowBtn: 'Mettre à jour',
    updateDownloading: 'Téléchargement de la mise à jour...',
    updateUpToDate: 'Vous utilisez la dernière version.',
  },
  de: {
    navOverview: 'Übersicht',
    navDownloader: 'Downloader',
    navConverter: 'Konverter',
    navDocs: 'Dokumente & Bilder',
    navTrim: 'Schneiden & Teilen',
    navCourses: 'Kursbibliothek',
    navSearch: 'Kurssuche',
    navQueue: 'Warteschlange',
    navSettings: 'Einstellungen',
    navMenu: 'Menü',
    localStorage: 'Lokaler Speicher',
    localWorkspace: 'Lokaler Arbeitsbereich',
    signInSignUp: 'Anmelden / Registrieren',
    lightMode: 'Hell',
    darkMode: 'Dunkel',
    keyboardShortcuts: 'Tastenkürzel',
    toggleThemeShortcut: 'Dunkles / helles Design wechseln',
    openShortcuts: 'Tastenkürzel öffnen',
    close: 'Schließen',
    cancel: 'Abbrechen',
    phoneDownloadShort: 'Download',
    onPhoneTitle: 'Direkt auf dem Handy herunterladen',
    onPhoneSubtitle:
      'Nutzt direkt deine Handyverbindung (ohne cookies.txt oder PC). Speichert in Download/StudyStream.',
    onPhonePlatformsBadge:
      'Unterstützt YouTube, TikTok, Instagram, Facebook, Snapchat, Vimeo, X, Reddit & 1.000+ Plattformen',
    onPhoneUrlLabel: 'Video- oder Social-Media-URL',
    onPhoneUrlPlaceholder: 'YouTube-, TikTok-, Instagram-, Facebook- oder Snapchat-Link einfügen',
    onPhoneInvalidUrl: 'Bitte eine gültige Video-URL beginnend mit https:// einfügen',
    onPhoneVideoMode: 'Video (MP4)',
    onPhoneAudioMode: 'Audio (MP3 / M4A)',
    onPhoneQuality: 'Qualität:',
    onPhoneFormat: 'Format:',
    onPhonePlaylistCheckbox: 'Gesamte Playlist auf dem Handy herunterladen',
    onPhoneSaving: 'Speichere in Download/StudyStream...',
    onPhoneStarting: 'Download-Engine wird gestartet...',
    onPhoneDownloading: 'Wird auf dem Handy heruntergeladen...',
    onPhoneKeepOpen: 'StudyStream geöffnet lassen, bis der Download fertig ist.',
    onPhoneCancelDownload: 'Download abbrechen',
    onPhoneDownloadAction: 'Herunterladen',
    onPhoneSavedTo: 'Gespeichert in Download/StudyStream',
    onPhoneDownloadBtn: 'Auf Handy laden (Ohne Cookies)',
    onPhoneSaveCloudBtn: 'In Cloud-Bibliothek speichern',
    downloaderTitle: 'Video-, Playlist- & Social-Media-Downloader',
    downloaderSubtitle:
      'Füge einen Link von YouTube, TikTok, Instagram, Facebook, Snapchat, Vimeo, X oder 1.000+ Seiten ein.',
    tabSingleVideo: 'Einzelvideo',
    tabPlaylist: 'Playlist',
    tabMusicMode: 'Musik / Audio',
    analyzeLink: 'Link prüfen',
    analyzePlaylist: 'Playlist prüfen',
    analyzingLink: 'Wird geprüft...',
    analyzingPlaylist: 'Playlist wird geprüft...',
    worksWith: 'Funktioniert mit:',
    andMoreSites: 'und über 1.000 weiteren Seiten',
    overviewTitle: 'Studio-Übersicht',
    overviewSubtitle: 'Verwalte Videos, Konvertierungen, Kapitel und Kurse an einem Ort.',
    newDownload: 'Neuer Download',
    quickStartGuide: 'Schnellstart',
    openStudio: 'Studio öffnen',
    landingCta: 'Studio starten',
    landingPlaceholder: 'YouTube-, TikTok-, Instagram-, Facebook- oder Snapchat-Link einfügen...',
    settingsTitle: 'Einstellungen, Sprache & Speicher',
    settingsSubtitle: 'App-Sprache festlegen, Standardqualität konfigurieren und Speicher verwalten.',
    languageSectionTitle: 'App-Sprache',
    languageSectionDesc:
      'StudyStream erkennt automatisch deine Handysprache. Ab Android 13 kannst du sie auch unter Einstellungen → Apps → StudyStream → Sprache festlegen.',
    languageFollowSystem: 'Systemsprache folgen (Automatisch)',
    languageCurrentLabel: 'Aktive Sprache',
    languageSourcePhoneApp: 'Android App-Spracheinstellungen',
    languageSourceSystem: 'Systemsprache',
    languageSourceManual: 'In-App-Auswahl',
    languageOpenPhoneSettings: 'Handy-Spracheinstellungen öffnen',
    languagePhoneSettingsHint: 'Pfad: Einstellungen → Apps → StudyStream → Sprache',
    languageManualLabel: 'Bevorzugte Sprache',
    languageChangedToast: 'App-Sprache aktualisiert.',
    languageSettingsOpenedToast: 'Android-Spracheinstellungen geöffnet.',
    updateSectionTitle: 'App-Updates (GitHub Releases)',
    updateSectionDesc:
      'StudyStream prüft GitHub Releases auf neue Android-APKs und installiert Updates direkt auf deinem Handy.',
    updateAvailableTitle: 'Neues StudyStream-Update verfügbar',
    updateCheckBtn: 'Nach Updates suchen',
    updateCheckingBtn: 'Suche läuft...',
    updateNowBtn: 'Jetzt aktualisieren',
    updateDownloading: 'APK-Update wird heruntergeladen...',
    updateUpToDate: 'Du verwendest die neueste Version.',
  },
  es: {
    navOverview: 'Resumen',
    navDownloader: 'Descargador',
    navConverter: 'Convertidor',
    navDocs: 'Docs e Imágenes',
    navTrim: 'Cortar y Dividir',
    navCourses: 'Biblioteca',
    navSearch: 'Buscar Cursos',
    navQueue: 'Cola e Historial',
    navSettings: 'Ajustes',
    navMenu: 'Menú',
    localStorage: 'Almacenamiento local',
    localWorkspace: 'Espacio local',
    signInSignUp: 'Iniciar sesión / Registro',
    lightMode: 'Claro',
    darkMode: 'Oscuro',
    keyboardShortcuts: 'Atajos de teclado',
    toggleThemeShortcut: 'Cambiar tema oscuro / claro',
    openShortcuts: 'Abrir atajos',
    close: 'Cerrar',
    cancel: 'Cancelar',
    phoneDownloadShort: 'Descargar',
    onPhoneTitle: 'Descargar directo en el teléfono',
    onPhoneSubtitle:
      'Usa la conexión de tu teléfono directamente (sin cookies.txt ni PC). Se guarda en Download/StudyStream.',
    onPhonePlatformsBadge:
      'Compatible con YouTube, TikTok, Instagram, Facebook, Snapchat, Vimeo, X, Reddit y más de 1,000 sitios',
    onPhoneUrlLabel: 'Enlace de video o red social',
    onPhoneUrlPlaceholder: 'Pega un enlace de YouTube, TikTok, Instagram, Facebook o Snapchat',
    onPhoneInvalidUrl: 'Pega una URL de video válida que empiece con https://',
    onPhoneVideoMode: 'Video (MP4)',
    onPhoneAudioMode: 'Audio (MP3 / M4A)',
    onPhoneQuality: 'Calidad:',
    onPhoneFormat: 'Formato:',
    onPhonePlaylistCheckbox: 'Descargar toda la lista en el teléfono (mantén la app abierta)',
    onPhoneSaving: 'Guardando en Download/StudyStream...',
    onPhoneStarting: 'Iniciando motor de descarga...',
    onPhoneDownloading: 'Descargando en el teléfono...',
    onPhoneKeepOpen: 'Mantén StudyStream abierto hasta que termine la descarga.',
    onPhoneCancelDownload: 'Cancelar descarga',
    onPhoneDownloadAction: 'Descargar',
    onPhoneSavedTo: 'Guardado en Download/StudyStream',
    onPhoneDownloadBtn: 'Descargar en teléfono (Sin cookies)',
    onPhoneSaveCloudBtn: 'Guardar en biblioteca en la nube',
    downloaderTitle: 'Descargador de Videos, Listas y Redes Sociales',
    downloaderSubtitle:
      'Pega cualquier enlace de YouTube, TikTok, Instagram, Facebook, Snapchat, Vimeo, X o más de 1,000 sitios.',
    tabSingleVideo: 'Video único',
    tabPlaylist: 'Lista de reproducción',
    tabMusicMode: 'Música / Audio',
    analyzeLink: 'Analizar enlace',
    analyzePlaylist: 'Analizar lista',
    analyzingLink: 'Analizando enlace...',
    analyzingPlaylist: 'Analizando lista...',
    worksWith: 'Funciona con:',
    andMoreSites: 'y más de 1,000 sitios',
    overviewTitle: 'Resumen del Estudio',
    overviewSubtitle: 'Administra clases, conversiones, capítulos y progreso desde un solo lugar.',
    newDownload: 'Nueva descarga',
    quickStartGuide: 'Guía rápida',
    openStudio: 'Abrir Estudio',
    landingCta: 'Iniciar Estudio',
    landingPlaceholder: 'Pega enlace de YouTube, TikTok, Instagram, Facebook o Snapchat...',
    settingsTitle: 'Ajustes, Idioma y Almacenamiento',
    settingsSubtitle: 'Configura el idioma de la app, la calidad predeterminada y el almacenamiento.',
    languageSectionTitle: 'Idioma de la aplicación',
    languageSectionDesc:
      'StudyStream detecta automáticamente el idioma de tu teléfono. En Android 13+, también puedes cambiarlo en Ajustes → Aplicaciones → StudyStream → Idioma.',
    languageFollowSystem: 'Seguir idioma del sistema (Automático)',
    languageCurrentLabel: 'Idioma activo',
    languageSourcePhoneApp: 'Ajustes de idioma de Android',
    languageSourceSystem: 'Idioma del sistema',
    languageSourceManual: 'Selección manual en la app',
    languageOpenPhoneSettings: 'Abrir ajustes de idioma del teléfono',
    languagePhoneSettingsHint: 'Ruta: Ajustes → Aplicaciones → StudyStream → Idioma',
    languageManualLabel: 'Idioma preferido',
    languageChangedToast: 'Idioma de la aplicación actualizado.',
    languageSettingsOpenedToast: 'Se abrieron los ajustes de idioma de Android.',
    updateSectionTitle: 'Actualizaciones (GitHub Releases)',
    updateSectionDesc:
      'StudyStream busca nuevas versiones APK en GitHub Releases e instala actualizaciones directamente en tu teléfono.',
    updateAvailableTitle: 'Nueva actualización de StudyStream disponible',
    updateCheckBtn: 'Buscar actualizaciones',
    updateCheckingBtn: 'Comprobando...',
    updateNowBtn: 'Actualizar ahora',
    updateDownloading: 'Descargando actualización APK...',
    updateUpToDate: 'Ya tienes la última versión.',
  },
  tr: {
    navOverview: 'Genel Bakış',
    navDownloader: 'İndirici',
    navConverter: 'Dönüştürücü',
    navDocs: 'Belgeler ve Görseller',
    navTrim: 'Kes ve Böl',
    navCourses: 'Kurs Kitaplığı',
    navSearch: 'Kurs Ara',
    navQueue: 'Sıra ve Geçmiş',
    navSettings: 'Ayarlar',
    navMenu: 'Menü',
    localStorage: 'Yerel Depolama',
    localWorkspace: 'Yerel Çalışma Alanı',
    signInSignUp: 'Giriş / Kayıt Ol',
    lightMode: 'Açık',
    darkMode: 'Koyu',
    keyboardShortcuts: 'Klavye Kısayolları',
    toggleThemeShortcut: 'Koyu / Açık Temayı Değiştir',
    openShortcuts: 'Kısayolları Aç',
    close: 'Kapat',
    cancel: 'İptal',
    phoneDownloadShort: 'İndir',
    onPhoneTitle: 'Doğrudan Telefona İndir',
    onPhoneSubtitle:
      'Telefon bağlantınızı doğrudan kullanır (cookies.txt veya PC gerekmez). Download/StudyStream klasörüne kaydedilir.',
    onPhonePlatformsBadge:
      'YouTube, TikTok, Instagram, Facebook, Snapchat, Vimeo, X, Reddit ve 1.000+ platformu destekler',
    onPhoneUrlLabel: 'Video veya Sosyal Medya Bağlantısı',
    onPhoneUrlPlaceholder: 'YouTube, TikTok, Instagram, Facebook veya Snapchat bağlantısını yapıştırın',
    onPhoneInvalidUrl: 'Lütfen https:// ile başlayan geçerli bir video bağlantısı yapıştırın',
    onPhoneVideoMode: 'Video (MP4)',
    onPhoneAudioMode: 'Ses (MP3 / M4A)',
    onPhoneQuality: 'Kalite:',
    onPhoneFormat: 'Format:',
    onPhonePlaylistCheckbox: 'Tüm oynatma listesini telefona indir (uygulamayı açık tutun)',
    onPhoneSaving: 'Download/StudyStream klasörüne kaydediliyor...',
    onPhoneStarting: 'İndirme motoru başlatılıyor...',
    onPhoneDownloading: 'Telefona indiriliyor...',
    onPhoneKeepOpen: 'İndirme bitene kadar StudyStream uygulamasını açık tutun.',
    onPhoneCancelDownload: 'İndirmeyi İptal Et',
    onPhoneDownloadAction: 'İndir',
    onPhoneSavedTo: 'Download/StudyStream klasörüne kaydedildi',
    onPhoneDownloadBtn: 'Telefona İndir (Çerezsiz)',
    onPhoneSaveCloudBtn: 'Bulut Kitaplığına Kaydet',
    downloaderTitle: 'Video, Oynatma Listesi ve Sosyal Medya İndirici',
    downloaderSubtitle:
      'YouTube, TikTok, Instagram, Facebook, Snapchat, Vimeo, X veya 1.000+ siteden bağlantı yapıştırın.',
    tabSingleVideo: 'Tek Video',
    tabPlaylist: 'Oynatma Listesi',
    tabMusicMode: 'Müzik / Ses',
    analyzeLink: 'Bağlantıyı İncele',
    analyzePlaylist: 'Listeyi İncele',
    analyzingLink: 'İnceleniyor...',
    analyzingPlaylist: 'Liste inceleniyor...',
    worksWith: 'Desteklenenler:',
    andMoreSites: 've 1.000+ diğer site',
    overviewTitle: 'Stüdyo Genel Bakış',
    overviewSubtitle: 'Dersleri, dönüştürmeleri, bölüm ayırmayı ve kurs ilerlemesini tek yerden yönetin.',
    newDownload: 'Yeni İndirme',
    quickStartGuide: 'Hızlı Başlangıç',
    openStudio: 'Stüdyoyu Aç',
    landingCta: 'Stüdyoyu Başlat',
    landingPlaceholder: 'YouTube, TikTok, Instagram, Facebook veya Snapchat bağlantısı yapıştırın...',
    settingsTitle: 'Ayarlar, Dil ve Depolama',
    settingsSubtitle: 'Uygulama dilini, varsayılan medya kalitesini ve yerel depolamayı yönetin.',
    languageSectionTitle: 'Uygulama Dili',
    languageSectionDesc:
      'StudyStream telefon sistem dilini otomatik algılar. Android 13 ve üzerinde Ayarlar → Uygulamalar → StudyStream → Dil menüsünden de değiştirebilirsiniz.',
    languageFollowSystem: 'Telefon / Sistem Dilini İzle (Otomatik)',
    languageCurrentLabel: 'Etkin Dil',
    languageSourcePhoneApp: 'Android Uygulama Dil Ayarları',
    languageSourceSystem: 'Telefon / Sistem Dili',
    languageSourceManual: 'Uygulama İçi Seçim',
    languageOpenPhoneSettings: 'Telefon Uygulama Dil Ayarlarını Aç',
    languagePhoneSettingsHint: 'Yol: Ayarlar → Uygulamalar → StudyStream → Dil',
    languageManualLabel: 'Tercih Edilen Dil',
    languageChangedToast: 'Uygulama dili güncellendi.',
    languageSettingsOpenedToast: 'Android uygulama dil ayarları açıldı.',
    updateSectionTitle: 'Uygulama Güncellemeleri (GitHub Releases)',
    updateSectionDesc:
      'StudyStream yeni Android APK sürümleri için GitHub Releases kontrol eder ve güncellemeleri doğrudan telefonunuza yükler.',
    updateAvailableTitle: 'Yeni StudyStream güncellemesi mevcut',
    updateCheckBtn: 'Güncellemeleri Denetle',
    updateCheckingBtn: 'Denetleniyor...',
    updateNowBtn: 'Şimdi Güncelle',
    updateDownloading: 'APK güncellemesi indiriliyor...',
    updateUpToDate: 'En güncel sürümü kullanıyorsunuz.',
  },
};

export interface I18nContextValue {
  language: SupportedLanguage;
  preference: LanguagePreference;
  dir: 'ltr' | 'rtl';
  source: 'app_settings' | 'system' | 'manual';
  nativeLocaleAvailable: boolean;
  supportsPerAppLanguage: boolean;
  detectedSystemTag: string;
  t: TranslationDict;
  languages: typeof SUPPORTED_LANGUAGE_META;
  setPreference: (pref: LanguagePreference) => void;
  openPhoneLanguageSettings: () => Promise<boolean>;
}

const I18nContext = createContext<I18nContextValue | null>(null);

function loadStoredPreference(): LanguagePreference {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw || raw === 'auto') return 'auto';
    if (SUPPORTED_LANGUAGE_META.some((m) => m.code === raw)) {
      return raw as SupportedLanguage;
    }
  } catch {
    // Ignore storage read restrictions
  }
  return 'auto';
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [preference, setPreferenceState] = useState<LanguagePreference>(() => loadStoredPreference());
  const [nativeInfo, setNativeInfo] = useState<NativeAndroidLocaleInfo | null>(null);
  const [browserTag, setBrowserTag] = useState<string>(() => detectBrowserLanguageTag());
  const nativeLocaleAvailable = isNativeAndroidLocaleAvailable();

  const refreshNativeLocale = useCallback(async () => {
    const info = await getNativeAndroidLocale();
    if (info) {
      setNativeInfo(info);
    }
    setBrowserTag(detectBrowserLanguageTag());
  }, []);

  useEffect(() => {
    void refreshNativeLocale();
    const unsubNative = subscribeNativeLocaleChange((info) => {
      setNativeInfo(info);
    });
    const onBrowserLangChange = () => {
      setBrowserTag(detectBrowserLanguageTag());
      void refreshNativeLocale();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void refreshNativeLocale();
      }
    };
    window.addEventListener('languagechange', onBrowserLangChange);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      unsubNative();
      window.removeEventListener('languagechange', onBrowserLangChange);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [refreshNativeLocale]);

  const setPreference = useCallback((next: LanguagePreference) => {
    setPreferenceState(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Ignore storage write errors
    }
    void setNativeAndroidAppLocale(next).then((updated) => {
      if (updated) {
        setNativeInfo(updated);
      }
    });
  }, []);

  // Resolution priority:
  // 1. Android 13+ Per-App Language Settings (Settings -> Apps -> StudyStream -> Language) when explicitly set
  // 2. Manual in-app language preference if user chose one
  // 3. Phone system language (via Android LocaleManager / Resources, or navigator.languages on Web/Desktop)
  const resolved = useMemo<{
    language: SupportedLanguage;
    source: 'app_settings' | 'system' | 'manual';
  }>(() => {
    if (nativeInfo?.source === 'app_settings') {
      return {
        language: resolveSupportedLanguage(nativeInfo.languageTag),
        source: 'app_settings',
      };
    }
    if (preference !== 'auto') {
      return {
        language: preference,
        source: 'manual',
      };
    }
    const rawTag = nativeInfo?.languageTag || browserTag;
    return {
      language: resolveSupportedLanguage(rawTag),
      source: 'system',
    };
  }, [nativeInfo, preference, browserTag]);

  const dir: 'ltr' | 'rtl' = isRtlLanguage(resolved.language) ? 'rtl' : 'ltr';

  useEffect(() => {
    document.documentElement.lang = resolved.language;
    document.documentElement.dir = dir;
  }, [resolved.language, dir]);

  const openPhoneLanguageSettings = useCallback(async () => {
    const res = await openAndroidAppLanguageSettings();
    return res.opened;
  }, []);

  const value = useMemo<I18nContextValue>(
    () => ({
      language: resolved.language,
      preference,
      dir,
      source: resolved.source,
      nativeLocaleAvailable,
      supportsPerAppLanguage: Boolean(nativeInfo?.supportsPerAppLanguage),
      detectedSystemTag: nativeInfo?.systemLanguageTag || browserTag,
      t: TRANSLATIONS[resolved.language],
      languages: SUPPORTED_LANGUAGE_META,
      setPreference,
      openPhoneLanguageSettings,
    }),
    [
      resolved.language,
      resolved.source,
      preference,
      dir,
      nativeLocaleAvailable,
      nativeInfo?.supportsPerAppLanguage,
      nativeInfo?.systemLanguageTag,
      browserTag,
      setPreference,
      openPhoneLanguageSettings,
    ]
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    throw new Error('useI18n must be used within an I18nProvider');
  }
  return ctx;
}
