import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildFfmpegConvertArgs,
  buildFixedChapters,
  extractChaptersFromDescription,
  filterDismissedSearchResults,
  formatBytes,
  formatDuration,
  getJobDisplayProgress,
  getPlaylistMissingCount,
  mergeDismissedIds,
  parseTimestamp,
  rankCourseSearchResults,
  resolveJobCourseId,
  resolveJobOutputDisplayNames,
} from './media-utils';
import {
  createCourseSchema,
  detectMediaPlatform,
  isBlockedMediaHost,
  sanitizeDownloadFilename,
  sanitizeFilename,
  updateLessonSchema,
  validateMediaUrl,
  validateYouTubeUrl,
  youtubeCourseSplitSchema,
} from './validation';

test('validateYouTubeUrl accepts valid video and playlist URLs and rejects SSRF/non-YouTube URLs', () => {
  const validVideo = validateYouTubeUrl('https://www.youtube.com/watch?v=cQP8WApzIQQ');
  assert.equal(validVideo.valid, true);
  assert.equal(validVideo.videoId, 'cQP8WApzIQQ');
  assert.equal(validVideo.isPlaylist, false);

  const validShort = validateYouTubeUrl('https://youtu.be/PFDu9oVAE-g');
  assert.equal(validShort.valid, true);
  assert.equal(validShort.videoId, 'PFDu9oVAE-g');

  const validPlaylist = validateYouTubeUrl('https://www.youtube.com/playlist?list=PLUl4u3cNGP63WbdDYBOZZ');
  assert.equal(validPlaylist.valid, true);
  assert.equal(validPlaylist.isPlaylist, true);

  const sharedPlaylist = validateYouTubeUrl('https://youtube.com/playlist?list=PLOORLoXkJA58&si=A62z_4j1cbdohW2e');
  assert.equal(sharedPlaylist.valid, true);
  assert.equal(sharedPlaylist.isPlaylist, true);
  assert.equal(sharedPlaylist.playlistId, 'PLOORLoXkJA58');
  assert.equal(sharedPlaylist.videoId, undefined);
  assert.equal(sharedPlaylist.normalizedUrl, 'https://www.youtube.com/playlist?list=PLOORLoXkJA58');

  // Security rejections
  assert.equal(validateYouTubeUrl('http://127.0.0.1:8080/watch?v=abc12345').valid, false);
  assert.equal(validateYouTubeUrl('http://169.254.169.254/latest/meta-data').valid, false);
  assert.equal(validateYouTubeUrl('javascript:alert(1)').valid, false);
  assert.equal(validateYouTubeUrl('file:///etc/passwd').valid, false);
  assert.equal(validateYouTubeUrl('https://user:pass@youtube.com/watch?v=cQP8WApzIQQ').valid, false);
  assert.equal(validateYouTubeUrl('https://evil-youtube.com/watch?v=cQP8WApzIQQ').valid, false);
});

test('sanitizeFilename strips traversal sequences and shell metacharacters', () => {
  assert.equal(sanitizeFilename('../../etc/passwd'), 'etc_passwd');
  assert.equal(sanitizeFilename('Lecture 01: Raft; rm -rf /'), 'Lecture_01_Raft_rm_-rf');
  assert.equal(sanitizeFilename('   ...   ', 'fallback_name'), 'fallback_name');
});

test('timestamp parsing, duration formatting, and byte formatting work accurately', () => {
  assert.equal(parseTimestamp('00:00'), 0);
  assert.equal(parseTimestamp('14:35'), 875);
  assert.equal(parseTimestamp('1:02:03'), 3723);
  assert.equal(parseTimestamp('3:05:07'), 11107);
  assert.equal(parseTimestamp('bad:time'), null);
  assert.equal(formatDuration(3723), '1:02:03');
  assert.equal(formatDuration(95), '01:35');
  assert.equal(formatBytes(1536), '1.5 KB');
});

test('extractChaptersFromDescription detects ordered chapters from YouTube descriptions', () => {
  const desc = [
    'Welcome to the course!',
    '00:00 Introduction & Setup',
    '08:15 - Core Storage Architecture',
    '21:40 | Raft Consensus Walkthrough',
    '45:00 Summary',
  ].join('\n');

  const chapters = extractChaptersFromDescription(desc, 3600);
  assert.equal(chapters.length, 4);
  assert.equal(chapters[0].title, 'Introduction & Setup');
  assert.equal(chapters[0].startSeconds, 0);
  assert.equal(chapters[0].endSeconds, 495);
  assert.equal(chapters[3].startSeconds, 2700);
  assert.equal(chapters[3].endSeconds, 3600);
});

test('extractChaptersFromDescription parses all 18 Arabic & English course timestamps from TDTl1--UAgE accurately', () => {
  const mlCourseTimestamps = `0:00:00 - الدرس 1: ما هو تعلم الآلة (What is Machine Learning)
0:07:57 - الدرس 2: أنواع تعلم الآلة (Types of Machine Learning)
0:17:23 - الدرس 3: مكتبة NumPy
0:28:11 - الدرس 4: مكتبة Pandas
0:37:08 - الدرس 5: تصور البيانات (Data Visualization)
0:42:44 - الدرس 6: الانحدار الخطي (Linear Regression)
0:49:36 - الدرس 7: تقسيم البيانات (Train / Test)
0:57:49 - الدرس 8: المعالجة المسبقة للبيانات (Data Preprocessing)
1:07:05 - الدرس 9: تهيئة الخصائص وخطوط المعالجة (Feature Scaling & Pipeline)
1:15:22 - الدرس 10: الانحدار اللوجستي (Logistic Regression)
1:28:04 - الدرس 11: فرط التعلّم والتحقق المتقاطع (Overfitting & Cross-Validation)
1:38:13 - الدرس 12: شجرة القرار (Decision Tree)
1:49:09 - الدرس 13: الغابة العشوائية وتعزيز التدرج (Random Forest & Gradient Boosting)
1:57:32 - الدرس 14: خوارزميتا KNN و SVM
2:07:42 - الدرس 15: التجميع وتقليل الأبعاد (K-Means & PCA)
2:17:33 - الدرس 16: الشبكات العصبية (Neural Networks)
2:46:17 - الدرس 17: مفاهيم مهمة في تعلم الآلة (ML Concepts You Should Know)
3:05:07 Titanic  - الدرس 18: المشروع العملي الكامل باستخدام بيانات`;

  const chapters = extractChaptersFromDescription(mlCourseTimestamps, 12000);
  assert.equal(chapters.length, 18);
  assert.equal(chapters[0].startSeconds, 0);
  assert.equal(chapters[0].endSeconds, 477);
  assert.equal(chapters[0].title, 'الدرس 1: ما هو تعلم الآلة (What is Machine Learning)');
  assert.equal(chapters[1].startSeconds, 477);
  assert.equal(chapters[1].endSeconds, 1043);
  assert.equal(chapters[15].startSeconds, 8253);
  assert.equal(chapters[16].startSeconds, 9977);
  assert.equal(chapters[17].startSeconds, 11107);
  assert.equal(chapters[17].endSeconds, 12000);
  assert.ok(chapters[17].title.includes('الدرس 18'));

  const validated = youtubeCourseSplitSchema.safeParse({
    url: 'https://www.youtube.com/watch?v=TDTl1--UAgE',
    mode: 'video',
    videoQuality: '720p',
    courseTitle: 'كورس Machine Learning عملي كامل بالعربي',
    chapters: chapters.map((c) => ({
      title: c.title,
      startSeconds: c.startSeconds,
      endSeconds: c.endSeconds,
    })),
    personalUseConfirmed: true,
  });
  assert.equal(validated.success, true);
});

test('buildFixedChapters divides video duration into numbered lessons', () => {
  const chapters = buildFixedChapters(60, 20, 'Lesson');
  assert.equal(chapters.length, 3);
  assert.equal(chapters[0].title, 'Lesson 01');
  assert.equal(chapters[2].endSeconds, 60);
});

test('rankCourseSearchResults prioritizes structured courses and computes like ratios', () => {
  const ranked = rankCourseSearchResults([
    {
      id: 'short_clip',
      url: 'https://www.youtube.com/watch?v=shortclip1',
      title: 'Quick Tip',
      channel: 'Random Channel',
      channelSubscribers: 1000,
      channelAuthorityScore: 0.2,
      durationSeconds: 180,
      views: 5000,
      likes: 80,
      uploadDate: '2022-01-01',
      thumbnail: '/thumb.jpg',
      isPlaylist: false,
      category: 'General',
      description: 'Short clip',
    },
    {
      id: 'mit_course',
      url: 'https://www.youtube.com/watch?v=mitcourse1',
      title: 'MIT 6.824 Distributed Systems Full Course',
      channel: 'MIT OpenCourseWare',
      channelSubscribers: 5400000,
      channelAuthorityScore: 0.98,
      durationSeconds: 4320,
      views: 1800000,
      likes: 85000,
      uploadDate: '2025-11-01',
      thumbnail: '/thumb.jpg',
      isPlaylist: true,
      itemCount: 20,
      category: 'Systems',
      description: 'Full lecture',
    },
  ]);

  assert.equal(ranked[0].id, 'mit_course');
  assert.equal(ranked[0].isLikelyCourse, true);
  assert.equal(ranked[1].isLikelyCourse, false);
  assert.ok(ranked[0].rankScore > ranked[1].rankScore);
});

test('buildFfmpegConvertArgs creates safe argument arrays with ID3 tags and loudnorm', () => {
  const args = buildFfmpegConvertArgs({
    inputPath: '/data/media/input.mp4',
    outputPath: '/data/media/out.mp3',
    targetFormat: 'mp3',
    preset: 'high',
    audioBitrate: '320k',
    normalizeLoudness: true,
    id3Tags: { title: 'Lecture 1', artist: 'MIT OCW' },
  });

  assert.ok(args.includes('-vn'));
  assert.ok(args.includes('libmp3lame'));
  assert.ok(args.includes('320k'));
  assert.ok(args.includes('loudnorm=I=-16:TP=-1.5:LRA=11'));
  assert.ok(args.includes('title=Lecture 1'));
  assert.ok(args.includes('artist=MIT OCW'));
});

test('filterDismissedSearchResults and mergeDismissedIds manage Course Search deletions cleanly', () => {
  const sample = rankCourseSearchResults([
    {
      id: 'course_a',
      url: 'https://www.youtube.com/watch?v=aaaa1111',
      title: 'Course A',
      channel: 'Channel A',
      channelSubscribers: 10000,
      channelAuthorityScore: 0.9,
      durationSeconds: 3600,
      views: 100000,
      likes: 5000,
      uploadDate: '2026-01-01',
      thumbnail: '/a.jpg',
      isPlaylist: true,
      itemCount: 10,
      category: 'CS',
      description: 'Desc A',
    },
    {
      id: 'course_b',
      url: 'https://www.youtube.com/watch?v=bbbb2222',
      title: 'Course B',
      channel: 'Channel B',
      channelSubscribers: 10000,
      channelAuthorityScore: 0.9,
      durationSeconds: 3600,
      views: 100000,
      likes: 5000,
      uploadDate: '2026-01-01',
      thumbnail: '/b.jpg',
      isPlaylist: true,
      itemCount: 12,
      category: 'CS',
      description: 'Desc B',
    },
  ]);

  assert.equal(filterDismissedSearchResults(sample, []).length, 2);
  const afterSingle = mergeDismissedIds([], ['course_a']);
  assert.deepEqual(
    filterDismissedSearchResults(sample, afterSingle).map((r) => r.id),
    ['course_b']
  );

  const afterClear = mergeDismissedIds(afterSingle, ['course_a', 'course_b']);
  assert.deepEqual(afterClear, ['course_a', 'course_b']);
  assert.equal(filterDismissedSearchResults(sample, afterClear).length, 0);
});

test('resolveJobCourseId resolves explicit createdCourseId and legacy playlist courses by filename or title', () => {
  const courses = [
    {
      id: 'course_react_legacy',
      title: 'Learn Reactjs',
      instructor: 'Elzero Web School',
      description: 'Playlist course',
      thumbnailUrl: '/thumb.jpg',
      tags: ['Playlist Import'],
      createdAt: '2026-12-23T00:00:00.000Z',
      modules: [
        {
          id: 'mod_1',
          courseId: 'course_react_legacy',
          title: 'Course Content',
          orderIndex: 0,
          lessons: [
            {
              id: 'les_1',
              moduleId: 'mod_1',
              courseId: 'course_react_legacy',
              title: 'Introduction To The Course',
              orderIndex: 0,
              durationSeconds: 738,
              mediaFilename: 'Learn_Reactjs__01_Intro_my0eypj0.mp4',
              notes: '',
              tags: [],
              completed: false,
              progressSeconds: 0,
              transcript: [],
              createdAt: '2026-12-23T00:00:00.000Z',
            },
          ],
        },
      ],
    },
  ];

  // 1. Explicit createdCourseId on playlist job payload matches directly
  assert.equal(
    resolveJobCourseId(
      {
        type: 'playlist_download',
        title: 'Playlist: Learn Reactjs (84 items)',
        outputFilename: 'Learn_Reactjs__01_Intro_my0eypj0.mp4',
        outputFiles: ['Learn_Reactjs__01_Intro_my0eypj0.mp4'],
        payload: { createdCourseId: 'course_react_legacy' },
      },
      courses
    ),
    'course_react_legacy'
  );

  // 2. Legacy playlist job without payload.createdCourseId falls back to matching lesson mediaFilename
  assert.equal(
    resolveJobCourseId(
      {
        type: 'playlist_download',
        title: 'Playlist: React Archive',
        outputFilename: 'Learn_Reactjs__01_Intro_my0eypj0.mp4',
        outputFiles: ['Learn_Reactjs__01_Intro_my0eypj0.mp4'],
        payload: { createCourse: true },
      },
      courses
    ),
    'course_react_legacy'
  );

  // 3. Fallback matches normalized playlist title if files differ or were re-linked
  assert.equal(
    resolveJobCourseId(
      {
        type: 'playlist_download',
        title: 'Playlist: Learn Reactjs (84 items)',
        payload: {},
      },
      courses
    ),
    'course_react_legacy'
  );

  // 4. Returns undefined when no matching course exists
  assert.equal(
    resolveJobCourseId(
      {
        type: 'playlist_download',
        title: 'Playlist: Unrelated Topic (5 items)',
        outputFilename: 'unrelated_01.mp4',
        payload: {},
      },
      courses
    ),
    undefined
  );
});

test('resolveJobOutputDisplayNames recovers Arabic playlist lesson titles from outputLabels or Course Library and enforces UTF-8 byte limit', () => {
  const arabicCourses = [
    {
      id: 'course_python_ar',
      title: 'كورس بايثون - تعلم بايثون من الصفر للإحتراف',
      instructor: 'Elzero Web School',
      description: 'Arabic Python playlist',
      thumbnailUrl: '/thumb.jpg',
      tags: ['Playlist Import'],
      createdAt: '2026-12-23T00:00:00.000Z',
      modules: [
        {
          id: 'mod_py_1',
          courseId: 'course_python_ar',
          title: 'Course Content',
          orderIndex: 0,
          lessons: [
            {
              id: 'les_py_18',
              moduleId: 'mod_py_1',
              courseId: 'course_python_ar',
              title: 'الدرس 18: المتغيرات والبيانات في بايثون',
              orderIndex: 0,
              durationSeconds: 600,
              mediaFilename: 'study_playlist__18_lesson_18_my0humt0.mp4',
              notes: '',
              tags: [],
              completed: false,
              progressSeconds: 0,
              transcript: [],
              createdAt: '2026-12-23T00:00:00.000Z',
            },
            {
              id: 'les_py_21',
              moduleId: 'mod_py_1',
              courseId: 'course_python_ar',
              title: 'الدرس 21: الجمل الشرطية If / Elif / Else',
              orderIndex: 1,
              durationSeconds: 720,
              mediaFilename: 'study_playlist__21_if_elif_else_my0humt0.mp4',
              notes: '',
              tags: [],
              completed: false,
              progressSeconds: 0,
              transcript: [],
              createdAt: '2026-12-23T00:00:00.000Z',
            },
          ],
        },
      ],
    },
  ];

  // Legacy playlist job whose disk filenames were stripped to study_playlist__... and has no outputLabels
  const legacyResolved = resolveJobOutputDisplayNames(
    {
      type: 'playlist_download',
      title: 'Playlist: كورس بايثون - تعلم بايثون من الصفر للإحتراف (2 items)',
      outputFilename: 'study_playlist__18_lesson_18_my0humt0.mp4',
      outputFiles: [
        'study_playlist__18_lesson_18_my0humt0.mp4',
        'study_playlist__21_if_elif_else_my0humt0.mp4',
      ],
      payload: { createCourse: true },
    },
    arabicCourses
  );

  assert.equal(legacyResolved.length, 2);
  assert.equal(legacyResolved[0].displayTitle, 'الدرس 18: المتغيرات والبيانات في بايثون');
  assert.equal(
    legacyResolved[0].downloadFilename,
    '01 - الدرس 18 - المتغيرات والبيانات في بايثون.mp4'
  );
  assert.equal(
    legacyResolved[1].downloadFilename,
    '02 - الدرس 21 - الجمل الشرطية If Elif Else.mp4'
  );

  // New playlist job with payload.outputLabels resolves even if Course Library isn't loaded yet
  const labeledResolved = resolveJobOutputDisplayNames(
    {
      type: 'playlist_download',
      title: 'Playlist: كورس بايثون',
      outputFilename: '01 - مقدمة.mp4',
      outputFiles: ['01 - مقدمة.mp4', '02 - التثبيت.mp4'],
      payload: {
        outputLabels: ['مقدمة شاملة عن اللغة', 'تثبيت المحرر والبدء'],
      },
    },
    []
  );
  assert.equal(labeledResolved[0].downloadFilename, '01 - مقدمة شاملة عن اللغة.mp4');
  assert.equal(labeledResolved[1].downloadFilename, '02 - تثبيت المحرر والبدء.mp4');

  // Very long Arabic filename stays safely within filesystem UTF-8 byte bounds
  const longArabic = 'دورة تعلم البرمجة بلغة بايثون من الصفر للاحتراف '.repeat(6);
  const safeLong = sanitizeDownloadFilename(longArabic, 'fallback', 150);
  assert.ok(Buffer.byteLength(safeLong, 'utf8') <= 150);
  assert.ok(safeLong.includes('بايثون'));
});

test('getPlaylistMissingCount and getJobDisplayProgress report honest partial counts and never show 100% for incomplete playlists', () => {
  // Structured partial playlist job
  const structuredPartial = {
    type: 'playlist_download' as const,
    status: 'completed' as const,
    progress: 90,
    stage: 'Saved 76/84 playlist items to Learn Reactjs/ (8 failed — click Retry Missing)',
    outputFiles: Array.from({ length: 76 }, (_, i) => `item_${i + 1}.mp4`),
    payload: { totalPlaylistItems: 84, missingCount: 8 },
  };
  assert.equal(getPlaylistMissingCount(structuredPartial), 8);
  assert.equal(getJobDisplayProgress(structuredPartial), 90);

  // Legacy Mac SQLite playlist job previously saved with progress=100
  const legacyPartial = {
    type: 'playlist_download' as const,
    status: 'completed' as const,
    progress: 100,
    stage: 'Saved 66/84 playlist items to Learn Reactjs/ (18 unavailable skipped)',
    outputFiles: Array.from({ length: 66 }, (_, i) => `item_${i + 1}.mp4`),
    payload: {},
  };
  assert.equal(getPlaylistMissingCount(legacyPartial), 18);
  assert.equal(getJobDisplayProgress(legacyPartial), 79);

  // 99/100 partial caps at 99% rather than rounding up to 100%
  const almostComplete = {
    type: 'playlist_download' as const,
    status: 'completed' as const,
    progress: 100,
    stage: 'Saved 99/100 playlist items to study_playlist/ (1 unavailable skipped)',
    outputFiles: Array.from({ length: 99 }, (_, i) => `item_${i + 1}.mp4`),
    payload: {},
  };
  assert.equal(getPlaylistMissingCount(almostComplete), 1);
  assert.equal(getJobDisplayProgress(almostComplete), 99);

  // Complete 84/84 playlist reports 0 missing and 100%
  const complete = {
    type: 'playlist_download' as const,
    status: 'completed' as const,
    progress: 100,
    stage: 'Saved 84 playlist items to Learn Reactjs/',
    outputFiles: Array.from({ length: 84 }, (_, i) => `item_${i + 1}.mp4`),
    payload: { totalPlaylistItems: 84, missingCount: 0 },
  };
  assert.equal(getPlaylistMissingCount(complete), 0);
  assert.equal(getJobDisplayProgress(complete), 100);

  // Cancelled or failed playlist with partial saved items reports exact missing count for Resume Missing
  const cancelledPartial = {
    type: 'playlist_download' as const,
    status: 'cancelled' as const,
    progress: 30,
    stage: 'Cancelled — saved 12/40 playlist items (28 missing — click Resume Missing)',
    outputFiles: Array.from({ length: 12 }, (_, i) => `item_${i + 1}.mp4`),
    payload: { totalPlaylistItems: 40, missingCount: 28 },
  };
  assert.equal(getPlaylistMissingCount(cancelledPartial), 28);
  assert.equal(getJobDisplayProgress(cancelledPartial), 30);

  const failedPartial = {
    type: 'playlist_download' as const,
    status: 'failed' as const,
    progress: 50,
    stage: 'Failed',
    outputFiles: Array.from({ length: 5 }, (_, i) => `item_${i + 1}.mp4`),
    payload: { totalPlaylistItems: 20 },
  };
  assert.equal(getPlaylistMissingCount(failedPartial), 15);
  assert.equal(getJobDisplayProgress(failedPartial), 25);
});

test('validateMediaUrl accepts major social platforms and blocks SSRF, IP literals, and flag-injection URLs', () => {
  const accepted: Array<[string, string, boolean]> = [
    ['https://www.youtube.com/watch?v=cQP8WApzIQQ', 'youtube', false],
    ['https://www.tiktok.com/@creator/video/7123456789012345678', 'tiktok', false],
    ['https://vm.tiktok.com/ZMexample/', 'tiktok', false],
    ['https://www.tiktok.com/@creator', 'tiktok', true],
    ['https://www.instagram.com/reel/Cxyz123456/', 'instagram', false],
    ['https://www.facebook.com/watch/?v=123456789012345', 'facebook', false],
    ['https://fb.watch/abcXYZ123/', 'facebook', false],
    ['https://vimeo.com/76979871', 'vimeo', false],
    ['https://vimeo.com/showcase/123456', 'vimeo', true],
    ['https://www.snapchat.com/spotlight/W7_EDlXWTBiXAEEniNoMPwAAY', 'snapchat', false],
    ['https://t.snapchat.com/abc12345', 'snapchat', false],
    ['https://x.com/user/status/1234567890123456789', 'x', false],
    ['https://www.reddit.com/r/learnprogramming/comments/abc123/demo/', 'reddit', false],
    ['https://clips.twitch.tv/ExampleClip', 'twitch', false],
    ['https://www.dailymotion.com/video/x7tgad0', 'dailymotion', false],
    ['https://www.pinterest.com/pin/123456789/', 'pinterest', false],
    ['https://soundcloud.com/artist/sets/study-mix', 'soundcloud', true],
    ['https://www.threads.net/@user/post/C12345', 'threads', false],
    ['https://www.linkedin.com/posts/someone_video-12345', 'linkedin', false],
    ['https://www.ted.com/talks/example_talk', 'other', false],
  ];

  for (const [url, expectedId, expectedPlaylist] of accepted) {
    const res = validateMediaUrl(url);
    assert.equal(res.valid, true, `Expected valid URL: ${url}`);
    assert.equal(res.platform?.id, expectedId, `Expected platform ${expectedId} for ${url}`);
    assert.equal(res.isPlaylist, expectedPlaylist, `Expected isPlaylist=${expectedPlaylist} for ${url}`);
  }

  assert.equal(detectMediaPlatform('vm.tiktok.com').label, 'TikTok');
  assert.equal(detectMediaPlatform('player.vimeo.com').label, 'Vimeo');

  // Strict SSRF, scheme, port, credential, and option-injection rejections
  const rejected = [
    '',
    'http://localhost/video.mp4',
    'http://127.0.0.1/video.mp4',
    'http://169.254.169.254/latest/meta-data/',
    'http://10.0.0.5/internal.mp4',
    'http://192.168.1.10/cam.mp4',
    'http://[::1]/secret',
    'http://2130706433/secret',
    'http://0x7f000001/secret',
    'http://intranet/video',
    'http://metadata.google.internal/computeMetadata/v1/',
    'https://vimeo.com:8080/76979871',
    'https://user:pass@tiktok.com/@a/video/1',
    'file:///etc/passwd',
    'javascript:alert(1)',
    '--exec=id https://vimeo.com/76979871',
    'https://vimeo.com/76979871\n--exec=whoami',
  ];
  for (const bad of rejected) {
    assert.equal(validateMediaUrl(bad).valid, false, `Expected rejected URL: ${bad}`);
  }

  assert.equal(isBlockedMediaHost('127.0.0.1'), true);
  assert.equal(isBlockedMediaHost('localhost'), true);
  assert.equal(isBlockedMediaHost('metadata.google.internal'), true);
  assert.equal(isBlockedMediaHost('tiktok.com'), false);
});

test('updateLessonSchema and createCourseSchema accept long playlist folder tags (>32 chars) when saving notes', () => {
  const longFolderTag = 'Python Full Course for Beginners - Complete Tutorial Series';
  assert.ok(longFolderTag.length > 32);

  const lessonRes = updateLessonSchema.safeParse({
    notes: 'Remember to review decorators and generators before the exam.',
    tags: ['Part 1', longFolderTag],
  });
  assert.equal(lessonRes.success, true);

  const courseRes = createCourseSchema.safeParse({
    title: 'Python Course',
    tags: ['Playlist', longFolderTag],
  });
  assert.equal(courseRes.success, true);

  const tooLongTag = 'a'.repeat(161);
  assert.equal(updateLessonSchema.safeParse({ tags: [tooLongTag] }).success, false);
});

test('extractChaptersFromDescription parses explicit start-end ranges and numbered music tracklists accurately', () => {
  const tracklist = [
    '01. 00:00 - 03:40 Opening Melody',
    '02. Midnight Rain (03:45 - 07:15)',
    '[07:20–10:50] Acoustic Outro',
  ].join('\n');

  const parsed = extractChaptersFromDescription(tracklist, 700);
  assert.equal(parsed.length, 3);
  assert.equal(parsed[0].title, 'Opening Melody');
  assert.equal(parsed[0].startSeconds, 0);
  assert.equal(parsed[0].endSeconds, 220);

  assert.equal(parsed[1].title, 'Midnight Rain');
  assert.equal(parsed[1].startSeconds, 225);
  assert.equal(parsed[1].endSeconds, 435);

  assert.equal(parsed[2].title, 'Acoustic Outro');
  assert.equal(parsed[2].startSeconds, 440);
  assert.equal(parsed[2].endSeconds, 650);
});


