import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import {
  assertPublicResolvedHost,
  createRateLimiter,
  createSessionToken,
  hashPassword,
  isPrivateOrReservedIp,
  isRateLimitExemptRequest,
  resolveAllowedCorsOrigin,
  resolveSafePath,
  verifyPassword,
  verifySessionToken,
} from './security';
import { resolveMediaBinaryPath } from './binaries';
import fs from 'node:fs';
import { deleteJob, getJob, MEDIA_DIR, saveJob } from './db';
import {
  buildCourseSplitPackZip,
  buildPlatformDownloadAttempts,
  buildPlaylistWorkChunks,
  buildQuickTimeMp4FormatSelector,
  buildQuickTimeMp4SortArg,
  buildUniversalSocialMp4FormatSelector,
  buildVideoFormatSelector,
  buildYouTubeAuthArgs,
  buildYouTubeDownloadAttempts,
  canonicalizeSnapchatSpotlightUrl,
  chunkPlaylistItems,
  clearYouTubeCookies,
  ensureQuickTimeCompatibleMp4,
  ensureYtDlpInstalled,
  executeYouTubePlaylistDownload,
  extractPermanentUnavailableVideoId,
  extractSnapchatSpotlightFromHtml,
  findTempPlaylistOutput,
  getYouTubeCookiesStatus,
  isAllowedSnapchatMediaHost,
  isAllowedSnapchatPageHost,
  isBotOrAuthError,
  isCloudRuntime,
  isPermanentlyUnavailableError,
  isSubtitleOnlyError,
  needsQuickTimeTranscode,
  parseYouTubePlaylistHtml,
  parseYouTubePlaylistHtmlWithContinuation,
  saveYouTubeCookies,
  setYouTubeBrowserMode,
  stripSubtitleArgs,
} from './media-engine';
import { buildZipArchive, buildZipFileOnDisk } from './zip-utils';
import {
  computeRangeChunks,
  extractFilenameFromDisposition,
  shouldUseDirectStreamingDownload,
} from '../src/lib/download';

test('resolveSafePath confines resolved targets inside baseDir and blocks traversal', () => {
  const base = '/tmp/studystream-media';
  const ok = resolveSafePath(base, 'lecture_01.mp4');
  assert.equal(ok, path.resolve(base, 'lecture_01.mp4'));

  assert.throws(() => resolveSafePath(base, '../secret.env'), /Path traversal/);
  assert.throws(() => resolveSafePath(base, '../../etc/passwd'), /Path traversal/);
  assert.throws(() => resolveSafePath(base, '/etc/passwd'), /Path traversal/);
  assert.throws(() => resolveSafePath(base, 'bad\0file.mp4'), /Invalid file path/);
});

test('scrypt password hashing and verification work with unique salts', () => {
  const hash1 = hashPassword('StudyStream2026!');
  const hash2 = hashPassword('StudyStream2026!');
  assert.notEqual(hash1, hash2);
  assert.equal(verifyPassword('StudyStream2026!', hash1), true);
  assert.equal(verifyPassword('WrongPassword', hash1), false);
});

test('HMAC Bearer session tokens verify valid tokens and reject tampered tokens', () => {
  const token = createSessionToken({
    id: 'usr_123',
    email: 'learner@example.com',
    displayName: 'Alex Learner',
  });

  const payload = verifySessionToken(token);
  assert.ok(payload);
  assert.equal(payload?.userId, 'usr_123');
  assert.equal(payload?.email, 'learner@example.com');

  const tampered = `${token.slice(0, -3)}xxx`;
  assert.equal(verifySessionToken(tampered), null);
});

test('buildZipArchive produces a valid PKZIP archive containing all entries at full size', () => {
  const f1 = Buffer.from('0:00:00 - الدرس 1: ما هو تعلم الآلة', 'utf8');
  const f2 = Buffer.alloc(1024, 0x42);
  const zip = buildZipArchive([
    { name: 'chapters.txt', data: f1 },
    { name: '../../evil_prefix/lesson_02.bin', data: f2 },
  ]);

  // Starts with PKZIP local file header signature 0x04034b50
  assert.equal(zip.readUInt32LE(0), 0x04034b50);
  // Ends with EOCD signature 0x06054b50 (22 bytes from end)
  assert.equal(zip.readUInt32LE(zip.length - 22), 0x06054b50);
  // Entry count in EOCD equals 2
  assert.equal(zip.readUInt16LE(zip.length - 12), 2);
  // Archive size is strictly greater than sum of raw payload bytes
  assert.ok(zip.length > f1.length + f2.length);
  // Path traversal stripped from archive entry names
  assert.equal(zip.includes(Buffer.from('../', 'utf8')), false);
});

test('saveYouTubeCookies validates Netscape YouTube cookies and cleans up cleanly', async () => {
  await ensureYtDlpInstalled();
  const cookiesFile = path.resolve(MEDIA_DIR, '..', '.youtube_cookies.txt');
  const existingBackup = fs.existsSync(cookiesFile) ? fs.readFileSync(cookiesFile, 'utf8') : null;
  try {
    assert.throws(() => saveYouTubeCookies(''), /empty/i);
    assert.throws(() => saveYouTubeCookies('not a cookie file'), /No valid Netscape/i);
    assert.throws(
      () => saveYouTubeCookies('.example.com\tTRUE\t/\tTRUE\t1893456000\tsid\tabc123'),
      /youtube\.com/i
    );

    const valid = [
      '# Netscape HTTP Cookie File',
      '.youtube.com\tTRUE\t/\tTRUE\t1893456000\tSID\ttest_session_value',
      '.youtube.com\tTRUE\t/\tTRUE\t1893456000\tPREF\ttz=UTC',
    ].join('\n');

    const saved = saveYouTubeCookies(valid);
    assert.equal(saved.configured, true);
    assert.equal(saved.cookieCount, 2);

    const status = getYouTubeCookiesStatus();
    assert.equal(status.configured, true);
    assert.equal(status.cookieCount, 2);
    assert.equal(status.ytDlpAvailable, true);

    clearYouTubeCookies();
    const afterClear = getYouTubeCookiesStatus();
    assert.equal(afterClear.configured, false);
  } finally {
    if (existingBackup !== null) {
      fs.writeFileSync(cookiesFile, existingBackup, { mode: 0o600 });
    }
  }
});

test('setYouTubeBrowserMode enforces strict browser allowlist and buildYouTubeAuthArgs resolves precedence', () => {
  assert.throws(() => setYouTubeBrowserMode('chrome; rm -rf /'), /Unsupported browser/i);
  assert.throws(() => setYouTubeBrowserMode('../../etc/passwd'), /Unsupported browser/i);

  try {
    assert.equal(setYouTubeBrowserMode('firefox'), 'firefox');
    assert.equal(setYouTubeBrowserMode('auto'), 'auto');

    // Auto mode selects first detected local browser
    const autoDetected = buildYouTubeAuthArgs({
      cookiesPath: null,
      browserMode: 'auto',
      detectedBrowsers: ['chrome', 'firefox'],
    });
    assert.deepEqual(autoDetected.args, ['--cookies-from-browser', 'chrome']);
    assert.equal(autoDetected.source, 'browser');
    assert.equal(autoDetected.activeBrowser, 'chrome');

    // Explicit cookies.txt takes precedence over browser mode
    const explicitFile = buildYouTubeAuthArgs({
      cookiesPath: '/tmp/cookies.txt',
      browserMode: 'auto',
      detectedBrowsers: ['chrome'],
    });
    assert.deepEqual(explicitFile.args, ['--cookies', '/tmp/cookies.txt']);

    // Disabled browser mode produces empty args
    const disabled = buildYouTubeAuthArgs({
      cookiesPath: null,
      browserMode: 'none',
      detectedBrowsers: ['chrome'],
    });
    assert.deepEqual(disabled.args, []);
    assert.equal(disabled.source, 'none');
  } finally {
    setYouTubeBrowserMode('auto');
  }
});

test('buildCourseSplitPackZip includes double-click Mac and Windows auto-downloaders', () => {
  const res = buildCourseSplitPackZip({
    courseTitle: 'Test ML Course',
    channel: 'Test Channel',
    sourceUrl: 'https://www.youtube.com/watch?v=TDTl1--UAgE',
    mode: 'video',
    videoQuality: '720p',
    audioBitrate: '192k',
    audioCodec: 'mp3',
    chapters: [{ title: 'Lesson 1', startSeconds: 0, endSeconds: 477 }],
    buildZip: buildZipArchive,
  });
  const zipPath = path.join(MEDIA_DIR, res.outputFilename);
  try {
    const raw = fs.readFileSync(zipPath);
    assert.equal(raw.includes(Buffer.from('Run-Download-Mac.command', 'utf8')), true);
    assert.equal(raw.includes(Buffer.from('Run-Download-Windows.bat', 'utf8')), true);
    assert.equal(raw.includes(Buffer.from('--cookies-from-browser', 'utf8')), true);
  } finally {
    if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath);
  }
});

test('saveJob persists updated payload fields on SQLite conflict upsert', () => {
  const testId = `job_test_payload_${Date.now()}`;
  const now = new Date().toISOString();
  try {
    saveJob({
      id: testId,
      type: 'youtube_course_split',
      title: 'Split Course: Test ML',
      status: 'queued',
      progress: 0,
      stage: 'Queued',
      source: 'https://www.youtube.com/watch?v=TDTl1--UAgE',
      payload: { url: 'https://www.youtube.com/watch?v=TDTl1--UAgE' },
      createdAt: now,
      updatedAt: now,
    });

    saveJob({
      id: testId,
      type: 'youtube_course_split',
      title: 'Split Course: Test ML',
      status: 'completed',
      progress: 100,
      stage: 'Completed',
      source: 'https://www.youtube.com/watch?v=TDTl1--UAgE',
      outputFilename: 'test_pack.zip',
      outputFiles: ['test_pack.zip'],
      outputSizeBytes: 17600,
      payload: {
        url: 'https://www.youtube.com/watch?v=TDTl1--UAgE',
        createdCourseId: 'course_ml_test_1',
        packKind: 'scripts-only',
        downloadNotice: 'Upload cookies.txt or local MP4 to export MP4 files.',
      },
      createdAt: now,
      updatedAt: now,
      completedAt: now,
    });

    const reloaded = getJob(testId);
    assert.ok(reloaded);
    assert.equal(reloaded?.payload.createdCourseId, 'course_ml_test_1');
    assert.equal(reloaded?.payload.packKind, 'scripts-only');
    assert.equal(
      reloaded?.payload.downloadNotice,
      'Upload cookies.txt or local MP4 to export MP4 files.'
    );
  } finally {
    deleteJob(testId);
  }
});

test('buildZipFileOnDisk streams multiple files into a valid PKZIP archive matching buildZipArchive', async () => {
  const tmpDir = path.join('/tmp', `studystream_zip_test_${Date.now()}`);
  fs.mkdirSync(tmpDir, { recursive: true });
  const fileA = path.join(tmpDir, '01_lesson.mp4');
  const fileB = path.join(tmpDir, '02_lesson.mp4');
  const outZip = path.join(tmpDir, 'bundle.zip');

  const bufA = Buffer.alloc(128 * 1024, 0x31);
  const bufB = Buffer.alloc(256 * 1024, 0x62);
  fs.writeFileSync(fileA, bufA);
  fs.writeFileSync(fileB, bufB);

  try {
    const result = await buildZipFileOnDisk(
      [
        { name: '01_lesson.mp4', filePath: fileA },
        { name: '02_lesson.mp4', filePath: fileB },
      ],
      outZip
    );
    assert.equal(result.fileCount, 2);
    assert.ok(result.sizeBytes > bufA.length + bufB.length);

    const diskZip = fs.readFileSync(outZip);
    assert.equal(diskZip.readUInt32LE(0), 0x04034b50);
    assert.equal(diskZip.readUInt32LE(diskZip.length - 22), 0x06054b50);
    assert.equal(diskZip.readUInt16LE(diskZip.length - 12), 2);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('computeRangeChunks and extractFilenameFromDisposition handle chunk boundaries and headers accurately', () => {
  const chunks = computeRangeChunks(25, 10);
  assert.deepEqual(chunks, [
    { start: 0, end: 9 },
    { start: 10, end: 19 },
    { start: 20, end: 24 },
  ]);
  assert.deepEqual(computeRangeChunks(0, 10), []);
  assert.equal(
    extractFilenameFromDisposition('attachment; filename="Machine_Learning_18_files.zip"', 'fallback.zip'),
    'Machine_Learning_18_files.zip'
  );
  assert.equal(
    extractFilenameFromDisposition(
      `attachment; filename="lesson.mp4"; filename*=UTF-8''${encodeURIComponent('01 - الدرس 1 - ما هو تعلم الآلة (What is Machine Learning).mp4')}`,
      'fallback.mp4'
    ),
    '01 - الدرس 1 - ما هو تعلم الآلة (What is Machine Learning).mp4'
  );
  assert.equal(extractFilenameFromDisposition(null, 'fallback.zip'), 'fallback.zip');
});

test('buildZipFileOnDisk preserves UTF-8 Arabic and English lesson titles inside PKZIP archives', async () => {
  const { sanitizeDownloadFilename } = await import('../src/lib/validation');
  const title1 = sanitizeDownloadFilename(
    'الدرس 1: ما هو تعلم الآلة (What is Machine Learning)',
    'Lesson 1'
  );
  assert.equal(title1, 'الدرس 1 - ما هو تعلم الآلة (What is Machine Learning)');
  assert.equal(
    sanitizeDownloadFilename('الدرس 7: تقسيم البيانات (Train / Test)', 'Lesson 7'),
    'الدرس 7 - تقسيم البيانات (Train Test)'
  );
  assert.equal(sanitizeDownloadFilename('../../../etc/passwd:*?"<>|', 'fallback'), 'etc passwd');

  const tmpDir = path.join('/tmp', `studystream_utf8_zip_${Date.now()}`);
  fs.mkdirSync(tmpDir, { recursive: true });
  const srcFile = path.join(tmpDir, 'source.mp4');
  const outZip = path.join(tmpDir, 'arabic_bundle.zip');
  fs.writeFileSync(srcFile, Buffer.alloc(4096, 0x55));

  try {
    const entryName = `01 - ${title1}.mp4`;
    const built = await buildZipFileOnDisk([{ name: entryName, filePath: srcFile }], outZip);
    assert.equal(built.fileCount, 1);
    const rawZip = fs.readFileSync(outZip);
    assert.equal(rawZip.includes(Buffer.from(entryName, 'utf8')), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('PKZIP builders mark .command and .sh entries with UNIX 0755 executable permissions for macOS double-click', () => {
  const zip = buildZipArchive([
    { name: 'Build-Mac-DMG.command', data: Buffer.from('#!/usr/bin/env bash\necho ok\n') },
    { name: 'README.txt', data: Buffer.from('hello') },
  ]);

  // Locate central directory offset from EOCD (last 22 bytes, offset 16)
  const cdOffset = zip.readUInt32LE(zip.length - 6);
  // First central directory header (Build-Mac-DMG.command)
  assert.equal(zip.readUInt32LE(cdOffset), 0x02014b50);
  assert.equal(zip.readUInt16LE(cdOffset + 4), 0x0314); // UNIX creator
  assert.equal(zip.readUInt32LE(cdOffset + 38) >>> 16, 0o100755); // Executable 0755

  const firstNameLen = zip.readUInt16LE(cdOffset + 28);
  const secondCdOffset = cdOffset + 46 + firstNameLen;
  // Second central directory header (README.txt)
  assert.equal(zip.readUInt32LE(secondCdOffset), 0x02014b50);
  assert.equal(zip.readUInt16LE(secondCdOffset + 4), 0x0314); // UNIX creator
  assert.equal(zip.readUInt32LE(secondCdOffset + 38) >>> 16, 0o100644); // Regular file 0644
});

test('isCloudRuntime and buildYouTubeDownloadAttempts prioritize zero-cookies direct downloads on local desktop', () => {
  assert.equal(isCloudRuntime({ STUDYSTREAM_DESKTOP: '1', K_SERVICE: 'svc' }), false);
  assert.equal(isCloudRuntime({ K_SERVICE: 'studystream' }), true);
  assert.equal(isCloudRuntime({}), false);

  // Local Mac/Windows with auto browser mode tries direct cookie-less first, android/tv second, then skips safari TCC
  const desktopAuto = buildYouTubeDownloadAttempts({
    cookiesPath: null,
    browserMode: 'auto',
    detectedBrowsers: ['safari', 'chrome', 'firefox'],
    isCloud: false,
  });
  assert.deepEqual(desktopAuto[0].extraArgs, []);
  assert.deepEqual(desktopAuto[1].extraArgs, [
    '--extractor-args',
    'youtube:player_client=android,tv_simply,web',
  ]);
  assert.equal(
    desktopAuto.some((a) => a.extraArgs.includes('safari')),
    false
  );
  assert.equal(
    desktopAuto.some((a) => a.extraArgs.includes('chrome')),
    true
  );

  // Uploaded cookies on desktop try cookies, mobile/TV client with cookies, then fall back to direct cookie-less if cookies expire
  const desktopCookies = buildYouTubeDownloadAttempts({
    cookiesPath: '/tmp/cookies.txt',
    browserMode: 'auto',
    detectedBrowsers: [],
    isCloud: false,
  });
  assert.deepEqual(desktopCookies[0].extraArgs, ['--cookies', '/tmp/cookies.txt']);
  assert.deepEqual(desktopCookies[1].extraArgs, [
    '--cookies',
    '/tmp/cookies.txt',
    '--extractor-args',
    'youtube:player_client=tv_simply,android,web',
  ]);
  assert.deepEqual(desktopCookies[2].extraArgs, []);

  // Cloud runtime tries default client then android_vr/tv_simply/web and ios/mweb fallbacks
  const cloudDirect = buildYouTubeDownloadAttempts({
    cookiesPath: null,
    browserMode: 'none',
    detectedBrowsers: [],
    isCloud: true,
  });
  assert.deepEqual(cloudDirect[0].extraArgs, []);
  assert.deepEqual(cloudDirect[1].extraArgs, [
    '--extractor-args',
    'youtube:player_client=android_vr,tv_simply,web',
  ]);
  assert.deepEqual(cloudDirect[2].extraArgs, [
    '--extractor-args',
    'youtube:player_client=ios,mweb',
  ]);
});

test('buildXlsxBuffer and parseXlsxBuffer preserve multi-sheet UTF-8 headers, strings, and numbers', async () => {
  const { buildXlsxBuffer, parseXlsxBuffer } = await import('./document-engine');
  const xlsxBuf = await buildXlsxBuffer([
    {
      name: 'Lessons',
      rows: [
        ['ID', 'Title', 'Minutes'],
        ['1', 'الدرس 1: ما هو تعلم الآلة', '8'],
        ['2', 'NumPy & Arrays', '12.5'],
      ],
    },
    {
      name: 'Summary',
      rows: [
        ['Metric', 'Value'],
        ['Total', '20.5'],
      ],
    },
  ]);

  assert.equal(xlsxBuf.readUInt32LE(0), 0x04034b50); // Valid PKZIP/OOXML
  const parsed = await parseXlsxBuffer(xlsxBuf);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].name, 'Lessons');
  assert.equal(parsed[0].rows[1][1], 'الدرس 1: ما هو تعلم الآلة');
  assert.equal(parsed[0].rows[2][2], '12.5');
  assert.equal(parsed[1].name, 'Summary');
  assert.equal(parsed[1].rows[1][1], '20.5');
});

test('delimited CSV/TSV, JSON sheet parsing, and wrapPngAsIco behave accurately', async () => {
  const {
    parseDelimitedText,
    serializeDelimitedText,
    parseJsonToSheets,
    wrapPngAsIco,
  } = await import('./document-engine');

  const csvRows = parseDelimitedText('Name,Notes\n"Alice, A.","Quoted ""Note"""\nBob,Simple', ',');
  assert.deepEqual(csvRows, [
    ['Name', 'Notes'],
    ['Alice, A.', 'Quoted "Note"'],
    ['Bob', 'Simple'],
  ]);
  const reserialized = serializeDelimitedText(csvRows, ',');
  assert.deepEqual(parseDelimitedText(reserialized, ','), csvRows);

  const jsonSheets = parseJsonToSheets(
    JSON.stringify([
      { topic: 'Regression', hours: 4 },
      { topic: 'Trees', hours: 6 },
    ])
  );
  assert.equal(jsonSheets.sheets[0].rows[0][0], 'topic');
  assert.equal(jsonSheets.sheets[0].rows[2][1], '6');

  const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 1, 2, 3]);
  const ico = wrapPngAsIco(fakePng, 128, 128);
  assert.equal(ico.readUInt16LE(0), 0); // Reserved
  assert.equal(ico.readUInt16LE(2), 1); // ICO type
  assert.equal(ico.readUInt16LE(4), 1); // 1 image
  assert.equal(ico.readUInt32LE(14), fakePng.length);
  assert.equal(ico.subarray(22).equals(fakePng), true);
});

test('docConvertRequestSchema validates document/image formats and rejects traversal payloads', async () => {
  const { docConvertRequestSchema } = await import('../src/lib/validation');

  const valid = docConvertRequestSchema.safeParse({
    sourceFilename: 'sample_study_schedule.xlsx',
    targetFormat: 'pdf',
    imageQuality: 90,
    pdfOrientation: 'landscape',
  });
  assert.equal(valid.success, true);

  const badFormat = docConvertRequestSchema.safeParse({
    sourceFilename: 'notes.docx',
    targetFormat: 'exe',
  });
  assert.equal(badFormat.success, false);

  const badSource = docConvertRequestSchema.safeParse({
    sourceFilename: '',
    targetFormat: 'pdf',
  });
  assert.equal(badSource.success, false);
});

test('executeDocumentOrImageConversion converts Excel, Word, PDF, and Images end-to-end', async () => {
  const {
    DOC_ENGINE_CAPABILITIES,
    ensureSampleDocumentAssets,
    executeDocumentOrImageConversion,
    parseXlsxBuffer,
    readPdfBuffer,
  } = await import('./document-engine');

  await ensureSampleDocumentAssets();
  const createdFiles: string[] = [];

  try {
    // 1. XLSX -> PDF & read back PDF
    const xlsxToPdf = await executeDocumentOrImageConversion({
      sourceFilename: 'sample_study_schedule.xlsx',
      targetFormat: 'pdf',
      pdfOrientation: 'auto',
    });
    createdFiles.push(...xlsxToPdf.outputFiles);
    const pdfBuf = fs.readFileSync(path.join(MEDIA_DIR, xlsxToPdf.outputFilename));
    assert.equal(pdfBuf.subarray(0, 4).toString('utf8'), '%PDF');

    // 2. XLSX -> DOCX
    const xlsxToDocx = await executeDocumentOrImageConversion({
      sourceFilename: 'sample_study_schedule.xlsx',
      targetFormat: 'docx',
    });
    createdFiles.push(...xlsxToDocx.outputFiles);
    const docxBuf = fs.readFileSync(path.join(MEDIA_DIR, xlsxToDocx.outputFilename));
    assert.equal(docxBuf.readUInt32LE(0), 0x04034b50);

    // 3. DOCX -> TXT
    const docxToTxt = await executeDocumentOrImageConversion({
      sourceFilename: 'sample_lecture_notes.docx',
      targetFormat: 'txt',
    });
    createdFiles.push(...docxToTxt.outputFiles);
    const txtContent = fs.readFileSync(path.join(MEDIA_DIR, docxToTxt.outputFilename), 'utf8');
    assert.equal(txtContent.includes('Key Invariants'), true);

    // 4. PDF -> XLSX & verify readable workbook + text extraction
    const parsedSamplePdf = await readPdfBuffer(
      fs.readFileSync(path.join(MEDIA_DIR, 'sample_syllabus.pdf'))
    );
    assert.equal(parsedSamplePdf.fullText.includes('StudyStream Course Syllabus'), true);

    const pdfToXlsx = await executeDocumentOrImageConversion({
      sourceFilename: 'sample_syllabus.pdf',
      targetFormat: 'xlsx',
    });
    createdFiles.push(...pdfToXlsx.outputFiles);
    const convertedSheets = await parseXlsxBuffer(
      fs.readFileSync(path.join(MEDIA_DIR, pdfToXlsx.outputFilename))
    );
    assert.ok(convertedSheets[0].rows.length >= 2);

    // 5. Image conversions when FFmpeg is present
    if (DOC_ENGINE_CAPABILITIES.ffmpeg) {
      const pngToWebp = await executeDocumentOrImageConversion({
        sourceFilename: 'sample_diagram.png',
        targetFormat: 'webp',
        imageQuality: 85,
        imageWidth: 320,
      });
      createdFiles.push(...pngToWebp.outputFiles);
      assert.ok(pngToWebp.sizeBytes > 100);

      const pngToJpg = await executeDocumentOrImageConversion({
        sourceFilename: 'sample_diagram.png',
        targetFormat: 'jpg',
        imageQuality: 90,
      });
      createdFiles.push(...pngToJpg.outputFiles);
      const jpgHeader = fs
        .readFileSync(path.join(MEDIA_DIR, pngToJpg.outputFilename))
        .subarray(0, 3);
      assert.equal(jpgHeader.equals(Buffer.from([0xff, 0xd8, 0xff])), true);

      const pngToIco = await executeDocumentOrImageConversion({
        sourceFilename: 'sample_diagram.png',
        targetFormat: 'ico',
      });
      createdFiles.push(...pngToIco.outputFiles);
      const icoBuf = fs.readFileSync(path.join(MEDIA_DIR, pngToIco.outputFilename));
      assert.equal(icoBuf.readUInt16LE(2), 1);

      // Multi-image merge -> PDF
      const mergedPdf = await executeDocumentOrImageConversion({
        sourceFilename: 'sample_diagram.png',
        sourceFilenames: ['sample_diagram.png', pngToWebp.outputFilename],
        targetFormat: 'pdf',
        mergeIntoSingleOutput: true,
      });
      createdFiles.push(...mergedPdf.outputFiles);
      const mergedParsed = await readPdfBuffer(
        fs.readFileSync(path.join(MEDIA_DIR, mergedPdf.outputFilename))
      );
      assert.equal(mergedParsed.pageCount, 2);
    }

    // 6. PDF -> PNG when Ghostscript is present
    if (DOC_ENGINE_CAPABILITIES.ghostscript) {
      const pdfToPng = await executeDocumentOrImageConversion({
        sourceFilename: 'sample_syllabus.pdf',
        targetFormat: 'png',
      });
      createdFiles.push(...pdfToPng.outputFiles);
      const pngHeader = fs
        .readFileSync(path.join(MEDIA_DIR, pdfToPng.outputFilename))
        .subarray(0, 4);
      assert.equal(pngHeader.equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])), true);
    }
  } finally {
    for (const fname of createdFiles) {
      const target = path.join(MEDIA_DIR, fname);
      if (fs.existsSync(target)) fs.unlinkSync(target);
    }
  }
});

test('computeUpscaledDimensions, schema validation, and 2x upscaling output exact dimensions', async () => {
  const { spawnSync } = await import('node:child_process');
  const {
    DOC_ENGINE_CAPABILITIES,
    computeUpscaledDimensions,
    ensureSampleDocumentAssets,
    executeDocumentOrImageConversion,
  } = await import('./document-engine');
  const { docConvertRequestSchema } = await import('../src/lib/validation');

  assert.deepEqual(computeUpscaledDimensions(961, 728, 2), { width: 1922, height: 1456 });
  assert.deepEqual(computeUpscaledDimensions(3000, 2000, 4), { width: 8000, height: 5333 });

  assert.equal(
    docConvertRequestSchema.safeParse({
      sourceFilename: 'sample_diagram.png',
      targetFormat: 'png',
      imageUpscaleFactor: 3,
      imageEnhanceSharpness: true,
    }).success,
    true
  );
  assert.equal(
    docConvertRequestSchema.safeParse({
      sourceFilename: 'sample_diagram.png',
      targetFormat: 'png',
      imageUpscaleFactor: 5,
    }).success,
    false
  );

  if (!DOC_ENGINE_CAPABILITIES.ffmpeg) return;

  await ensureSampleDocumentAssets();
  const createdFiles: string[] = [];
  try {
    const upscaled = await executeDocumentOrImageConversion({
      sourceFilename: 'sample_diagram.png',
      targetFormat: 'png',
      imageUpscaleFactor: 2,
      imageEnhanceSharpness: true,
    });
    createdFiles.push(...upscaled.outputFiles);
    assert.equal(upscaled.summary.includes('1280×720'), true);

    const outPath = path.join(MEDIA_DIR, upscaled.outputFilename);
    const probe = spawnSync(
      'ffprobe',
      ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=s=x:p=0', outPath],
      { encoding: 'utf8' }
    );
    if (probe.status === 0) {
      assert.equal(probe.stdout.trim(), '1280x720');
    }

    // Manual width & height resizing + compression (PNG palette optimization + JPG compression)
    const compressedResizedPng = await executeDocumentOrImageConversion({
      sourceFilename: 'sample_diagram.png',
      targetFormat: 'png',
      imageWidth: 960,
      imageHeight: 540,
      imageQuality: 55,
      imageCompress: true,
      imageStripMetadata: true,
      imageEnhanceSharpness: true,
    });
    createdFiles.push(...compressedResizedPng.outputFiles);
    assert.equal(compressedResizedPng.summary.includes('960×540'), true);
    assert.equal(compressedResizedPng.summary.includes('Compressed'), true);
    assert.ok(compressedResizedPng.sizeBytes > 0);
    const probeManual = spawnSync(
      'ffprobe',
      [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=width,height',
        '-of',
        'csv=s=x:p=0',
        path.join(MEDIA_DIR, compressedResizedPng.outputFilename),
      ],
      { encoding: 'utf8' }
    );
    if (probeManual.status === 0) {
      assert.equal(probeManual.stdout.trim(), '960x540');
    }

    const compressedJpg = await executeDocumentOrImageConversion({
      sourceFilename: 'sample_diagram.png',
      targetFormat: 'jpg',
      imageQuality: 45,
      imageCompress: true,
      imageStripMetadata: true,
    });
    createdFiles.push(...compressedJpg.outputFiles);
    assert.equal(compressedJpg.summary.includes('Compressed'), true);
    assert.ok(compressedJpg.sizeBytes > 0);
  } finally {
    for (const fname of createdFiles) {
      const target = path.join(MEDIA_DIR, fname);
      if (fs.existsSync(target)) fs.unlinkSync(target);
    }
  }
});

test('playlist helpers classify subtitle 429 errors, strip subtitle flags, and partition 30 items cleanly', async () => {
  const { playlistDownloadSchema } = await import('../src/lib/validation');

  assert.equal(
    isSubtitleOnlyError("ERROR: Unable to download video subtitles for 'en': HTTP Error 429: Too Many Requests"),
    true
  );
  assert.equal(isSubtitleOnlyError('Sign in to confirm you’re not a bot'), false);
  assert.equal(isBotOrAuthError('ERROR: Sign in to confirm you’re not a bot'), true);

  const stripped = stripSubtitleArgs([
    '--no-playlist',
    '--write-subs',
    '--write-auto-subs',
    '--sub-format',
    'vtt',
    '--sub-langs',
    'en,en-orig,ar',
    '--embed-subs',
    '-o',
    '/tmp/out.mp4',
  ]);
  assert.deepEqual(stripped, ['--no-playlist', '-o', '/tmp/out.mp4']);

  const items30 = Array.from({ length: 30 }, (_, idx) => idx + 1);
  const batches = chunkPlaylistItems(items30, 4);
  assert.deepEqual(
    batches.map((b) => b.length),
    [8, 8, 7, 7]
  );
  assert.deepEqual(batches.flat(), items30);

  const items84 = Array.from({ length: 84 }, (_, idx) => idx + 1);
  const workChunks84 = buildPlaylistWorkChunks(items84, 8);
  assert.equal(workChunks84.length, 21);
  assert.equal(workChunks84[0].length, 4);
  assert.deepEqual(workChunks84.flat(), items84);

  const items130 = Array.from({ length: 130 }, (_, idx) => idx + 1);
  const desktopChunks130 = buildPlaylistWorkChunks(items130, 6, 8);
  assert.equal(desktopChunks130.length, 17);
  assert.equal(desktopChunks130[0].length, 8);
  assert.deepEqual(desktopChunks130.flat(), items130);

  const defaultParsed = playlistDownloadSchema.safeParse({
    url: 'https://youtube.com/playlist?list=PLOORLoXkJA58&si=2n8UX1JwvtjpBWzx',
    personalUseConfirmed: true,
  });
  assert.equal(defaultParsed.success, true);
  if (defaultParsed.success) {
    assert.equal(defaultParsed.data.downloadSubtitles, false);
  }
});

test('executeYouTubePlaylistDownload runs parallel batches, skips subtitles by default, and recovers from subtitle 429 & missing items', async () => {
  const tmpDir = path.join('/tmp', `studystream_pl_test_${Date.now()}`);
  fs.mkdirSync(tmpDir, { recursive: true });

  const makeItems = (count: number) =>
    Array.from({ length: count }, (_, idx) => ({
      index: idx + 1,
      id: `vid_${String(idx + 1).padStart(2, '0')}`,
      url: `https://www.youtube.com/watch?v=vid_${String(idx + 1).padStart(2, '0')}`,
      title: `React Lesson ${idx + 1}`,
      channel: 'Learn React',
      durationSeconds: 300,
      thumbnail: '/thumb.jpg',
    }));

  try {
    // 1. Subtitles OFF by default + parallel 3-worker execution + live in-flight per-item progress
    let callCount = 0;
    const progressEvents: Array<{ pct: number; stage: string }> = [];
    const parallelRes = await executeYouTubePlaylistDownload({
      items: makeItems(6),
      folderPrefix: 'Learn Reactjs',
      mode: 'video',
      videoQuality: '720p',
      audioBitrate: '192k',
      audioCodec: 'mp3',
      downloadSubtitles: false,
      signal: new AbortController().signal,
      onProgress: (pct, stage) => {
        progressEvents.push({ pct, stage });
      },
      mediaDir: tmpDir,
      authAttemptsOverride: [{ label: 'Direct test', extraArgs: [] }],
      maxWorkers: 3,
      runProcess: async (_bin, args, opts) => {
        callCount += 1;
        assert.equal(args.includes('--write-subs'), false);
        assert.equal(args.includes('--http-chunk-size'), true);
        assert.equal(args[args.indexOf('--http-chunk-size') + 1], '10M');
        assert.equal(args.includes('--no-check-formats'), true);
        assert.equal(args.includes('--cache-dir'), true);
        assert.equal(args.includes('--no-write-thumbnail'), true);
        const oIdx = args.indexOf('-o');
        const tmpl = args[oIdx + 1];
        const urls = args.filter((a) => a.startsWith('https://'));
        assert.equal(urls.length, 2);
        for (const u of urls) {
          const id = new URL(u).searchParams.get('v')!;
          const outFile = tmpl.replace('%(id)s', id).replace('%(ext)s', 'mp4');
          fs.writeFileSync(outFile, Buffer.alloc(1024, 0x11));
          opts?.onStdoutLine?.(`__SS_DONE__:${id}`);
          await new Promise((r) => setTimeout(r, 15));
        }
        return { stdout: '[download] 100%', stderr: '' };
      },
    });
    assert.equal(callCount, 3);
    assert.equal(parallelRes.items.length, 6);
    assert.equal(parallelRes.skippedCount, 0);
    assert.equal(parallelRes.subtitleFallbackUsed, false);
    assert.equal(parallelRes.items[0].outputFilename.startsWith('01 - React Lesson 1_'), true);
    assert.equal(
      progressEvents.some((e) => /Downloaded [1-5]\/6 playlist items/.test(e.stage) && e.pct > 15),
      true
    );

    // 1a. Verify Arabic playlist titles preserve full Arabic characters cleanly on disk
    const arabicItems = [
      {
        index: 1,
        id: 'ar_vid_01',
        url: 'https://www.youtube.com/watch?v=ar_vid_01',
        title: 'الدرس 18: المتغيرات في بايثون',
        channel: 'Elzero Web School',
        durationSeconds: 300,
        thumbnail: '/thumb.jpg',
      },
    ];
    const arabicRes = await executeYouTubePlaylistDownload({
      items: arabicItems,
      folderPrefix: 'كورس بايثون',
      mode: 'video',
      videoQuality: '720p',
      audioBitrate: '192k',
      audioCodec: 'mp3',
      downloadSubtitles: false,
      signal: new AbortController().signal,
      onProgress: () => {},
      mediaDir: tmpDir,
      authAttemptsOverride: [{ label: 'Direct test', extraArgs: [] }],
      maxWorkers: 1,
      runProcess: async (_bin, args, opts) => {
        const tmpl = args[args.indexOf('-o') + 1];
        fs.writeFileSync(tmpl.replace('%(id)s', 'ar_vid_01').replace('%(ext)s', 'mp4'), Buffer.alloc(512, 0x15));
        opts?.onStdoutLine?.('__SS_DONE__:ar_vid_01');
        return { stdout: '[download] 100%', stderr: '' };
      },
    });
    assert.equal(arabicRes.items.length, 1);
    assert.equal(arabicRes.items[0].outputFilename.includes('الدرس 18 - المتغيرات في بايثون'), true);
    assert.ok(Buffer.byteLength(arabicRes.items[0].outputFilename, 'utf8') <= 220);

    // 1b. Verify 84-item playlist uses 8x parallel workers & 21 small work-stealing chunks (never huge 14-item stalls)
    let calls84 = 0;
    const progress84: number[] = [];
    const default84Res = await executeYouTubePlaylistDownload({
      items: makeItems(84),
      folderPrefix: 'React84',
      mode: 'video',
      videoQuality: '1080p',
      audioBitrate: '192k',
      audioCodec: 'mp3',
      signal: new AbortController().signal,
      onProgress: (pct) => {
        progress84.push(pct);
      },
      mediaDir: tmpDir,
      authAttemptsOverride: [{ label: 'Direct test', extraArgs: [] }],
      runProcess: async (_bin, args, opts) => {
        calls84 += 1;
        assert.equal(args[args.indexOf('--concurrent-fragments') + 1], '4');
        const oIdx = args.indexOf('-o');
        const tmpl = args[oIdx + 1];
        const urls = args.filter((a) => a.startsWith('https://'));
        assert.equal(urls.length, 4);
        for (const u of urls) {
          const id = new URL(u).searchParams.get('v')!;
          fs.writeFileSync(tmpl.replace('%(id)s', id).replace('%(ext)s', 'mp4'), Buffer.alloc(512, 0x12));
          opts?.onStdoutLine?.(`__SS_DONE__:${id}`);
        }
        return { stdout: '[download] 100%', stderr: '' };
      },
    });
    assert.equal(calls84, 21);
    assert.equal(default84Res.items.length, 84);
    assert.equal(progress84.some((p) => p >= 50 && p < 95), true);

    // 2. Explicit subtitles + HTTP 429 subtitle rate-limit triggers automatic non-fatal retry without subtitles
    const sub429Res = await executeYouTubePlaylistDownload({
      items: makeItems(4),
      folderPrefix: 'Sub429 Test',
      mode: 'video',
      videoQuality: '720p',
      audioBitrate: '192k',
      audioCodec: 'mp3',
      downloadSubtitles: true,
      signal: new AbortController().signal,
      onProgress: () => {},
      mediaDir: tmpDir,
      authAttemptsOverride: [{ label: 'Direct test', extraArgs: [] }],
      maxWorkers: 2,
      runProcess: async (_bin, args) => {
        const oIdx = args.indexOf('-o');
        const tmpl = args[oIdx + 1];
        const urls = args.filter((a) => a.startsWith('https://'));
        if (args.includes('--write-subs')) {
          // Simulate first item downloading, then hitting YouTube 429 on subtitles
          const firstId = new URL(urls[0]).searchParams.get('v')!;
          fs.writeFileSync(tmpl.replace('%(id)s', firstId).replace('%(ext)s', 'mp4'), Buffer.alloc(512, 0x22));
          throw new Error("ERROR: Unable to download video subtitles for 'en': HTTP Error 429: Too Many Requests");
        }
        for (const u of urls) {
          const id = new URL(u).searchParams.get('v')!;
          fs.writeFileSync(tmpl.replace('%(id)s', id).replace('%(ext)s', 'mp4'), Buffer.alloc(512, 0x33));
        }
        return { stdout: '[download] 100%', stderr: '' };
      },
    });
    assert.equal(sub429Res.items.length, 4);
    assert.equal(sub429Res.skippedCount, 0);
    assert.equal(sub429Res.subtitleFallbackUsed, true);

    // 3. Permanent unavailability (1 private video out of 4) keeps all 3 working videos & marks permanent
    let privateVidAttempts = 0;
    const partialRes = await executeYouTubePlaylistDownload({
      items: makeItems(4),
      folderPrefix: 'Partial Test',
      mode: 'video',
      videoQuality: '720p',
      audioBitrate: '192k',
      audioCodec: 'mp3',
      signal: new AbortController().signal,
      onProgress: () => {},
      mediaDir: tmpDir,
      authAttemptsOverride: [{ label: 'Direct test', extraArgs: [] }],
      maxWorkers: 2,
      recoveryDelayMs: 0,
      runProcess: async (_bin, args, opts) => {
        const oIdx = args.indexOf('-o');
        const tmpl = args[oIdx + 1];
        const urls = args.filter((a) => a.startsWith('https://'));
        for (const u of urls) {
          const id = new URL(u).searchParams.get('v')!;
          if (id === 'vid_03') {
            privateVidAttempts += 1;
            continue;
          }
          fs.writeFileSync(tmpl.replace('%(id)s', id).replace('%(ext)s', 'mp4'), Buffer.alloc(512, 0x44));
        }
        if (urls.some((u) => u.includes('vid_03'))) {
          opts?.onStderrLine?.('ERROR: [youtube] vid_03: Private video');
          throw new Error('ERROR: [youtube] vid_03: Private video');
        }
        return { stdout: '[download] 100%', stderr: '' };
      },
    });
    assert.equal(partialRes.items.length, 3);
    assert.equal(partialRes.skippedCount, 1);
    assert.equal(partialRes.permanentUnavailableCount, 1);
    assert.equal(partialRes.failedItems.length, 1);
    assert.equal(partialRes.failedItems[0].id, 'vid_03');
    assert.equal(partialRes.failedItems[0].permanent, true);
    assert.equal(privateVidAttempts, 1); // Permanent private video is not wastefully retried
    assert.deepEqual(
      partialRes.items.map((i) => i.id),
      ['vid_01', 'vid_02', 'vid_04']
    );

    // 3b. Transient HTTP 403/429 failure on 1 video inside a 4-item chunk is automatically recovered to 4/4
    const seenCounts = new Map<string, number>();
    const recoveredRes = await executeYouTubePlaylistDownload({
      items: makeItems(4),
      folderPrefix: 'AutoRecover Test',
      mode: 'video',
      videoQuality: '720p',
      audioBitrate: '192k',
      audioCodec: 'mp3',
      signal: new AbortController().signal,
      onProgress: () => {},
      mediaDir: tmpDir,
      authAttemptsOverride: [{ label: 'Direct test', extraArgs: [] }],
      maxWorkers: 2,
      recoveryDelayMs: 0,
      runProcess: async (_bin, args, opts) => {
        const oIdx = args.indexOf('-o');
        const tmpl = args[oIdx + 1];
        const urls = args.filter((a) => a.startsWith('https://'));
        let transientFailed = false;
        for (const u of urls) {
          const id = new URL(u).searchParams.get('v')!;
          const attempt = (seenCounts.get(id) || 0) + 1;
          seenCounts.set(id, attempt);
          // Fail vid_02 transiently with HTTP 403 on its first attempt only
          if (id === 'vid_02' && attempt === 1) {
            transientFailed = true;
            opts?.onStderrLine?.('ERROR: [youtube] vid_02: HTTP Error 403: Forbidden');
            continue;
          }
          fs.writeFileSync(tmpl.replace('%(id)s', id).replace('%(ext)s', 'mp4'), Buffer.alloc(512, 0x55));
          opts?.onStdoutLine?.(`__SS_DONE__:${id}`);
        }
        if (transientFailed) {
          throw new Error('ERROR: [youtube] vid_02: HTTP Error 403: Forbidden');
        }
        return { stdout: '[download] 100%', stderr: '' };
      },
    });
    assert.equal(recoveredRes.items.length, 4);
    assert.equal(recoveredRes.skippedCount, 0);
    assert.equal(recoveredRes.failedItems.length, 0);
    assert.equal(seenCounts.get('vid_02'), 2);
    assert.deepEqual(
      recoveredRes.items.map((i) => i.id),
      ['vid_01', 'vid_02', 'vid_03', 'vid_04']
    );

    // 3c. Verify permanent vs transient error classification helpers
    assert.equal(isPermanentlyUnavailableError('ERROR: [youtube] abc12345678: Private video'), true);
    assert.equal(
      isPermanentlyUnavailableError('ERROR: [youtube] abc12345678: Video unavailable. This video has been removed by the uploader'),
      true
    );
    assert.equal(isPermanentlyUnavailableError('ERROR: HTTP Error 403: Forbidden'), false);
    assert.equal(isPermanentlyUnavailableError('ERROR: HTTP Error 429: Too Many Requests'), false);
    assert.equal(
      extractPermanentUnavailableVideoId('ERROR: [youtube] dQw4w9WgXcQ: Private video'),
      'dQw4w9WgXcQ'
    );
    assert.equal(
      extractPermanentUnavailableVideoId('ERROR: [youtube] dQw4w9WgXcQ: HTTP Error 403: Forbidden'),
      null
    );

    // 4. Fail-fast bot-block circuit breaker aborts rejected session after first chunks instead of spinning through 20 items
    let botChunkCalls = 0;
    const botRes = await executeYouTubePlaylistDownload({
      items: makeItems(20),
      folderPrefix: 'BotFailFast',
      mode: 'video',
      videoQuality: '720p',
      audioBitrate: '192k',
      audioCodec: 'mp3',
      signal: new AbortController().signal,
      onProgress: () => {},
      mediaDir: tmpDir,
      authAttemptsOverride: [{ label: 'Cookies test', extraArgs: [] }],
      maxWorkers: 2,
      recoveryDelayMs: 0,
      runProcess: async (_bin, _args, opts) => {
        botChunkCalls += 1;
        opts?.onStderrLine?.('ERROR: [youtube] vid: Sign in to confirm you’re not a bot.');
        opts?.onStderrLine?.('ERROR: [youtube] vid: Sign in to confirm you’re not a bot.');
        throw new Error('ERROR: [youtube] vid: Sign in to confirm you’re not a bot.');
      },
    });
    assert.equal(botRes.items.length, 0);
    assert.equal(botChunkCalls < 6, true);
    assert.equal(isBotOrAuthError(botRes.skippedReasons[0] || ''), true);

    // 5. Monotonic progress on 130-item playlist (no 7% -> 6% backwards loop) + preferredAttemptIdx reuse
    const monoEvents: Array<{ pct: number; stage: string }> = [];
    const attemptCallsByIdx = new Map<string, number>();
    const monoRes = await executeYouTubePlaylistDownload({
      items: makeItems(130),
      folderPrefix: 'React130',
      mode: 'video',
      videoQuality: '720p',
      audioBitrate: '192k',
      audioCodec: 'mp3',
      signal: new AbortController().signal,
      onProgress: (pct, stage) => {
        monoEvents.push({ pct, stage });
      },
      mediaDir: tmpDir,
      authAttemptsOverride: [
        { label: 'Flaky attempt 0', extraArgs: ['--extractor-args', 'bad=0'] },
        { label: 'Working attempt 1', extraArgs: ['--extractor-args', 'good=1'] },
      ],
      maxWorkers: 2,
      recoveryDelayMs: 0,
      runProcess: async (_bin, args, opts) => {
        const key = args.includes('bad=0') ? 'bad' : 'good';
        attemptCallsByIdx.set(key, (attemptCallsByIdx.get(key) || 0) + 1);
        if (key === 'bad') {
          opts?.onStderrLine?.('ERROR: [youtube] x: HTTP Error 403: Forbidden');
          opts?.onStderrLine?.('ERROR: [youtube] x: HTTP Error 403: Forbidden');
          opts?.onStderrLine?.('ERROR: [youtube] x: HTTP Error 403: Forbidden');
          throw new Error('HTTP Error 403: Forbidden');
        }
        assert.equal(args.includes('--http-chunk-size'), false);
        assert.equal(args[args.indexOf('--concurrent-fragments') + 1], '1');
        const oIdx = args.indexOf('-o');
        const tmpl = args[oIdx + 1];
        const urls = args.filter((a) => a.startsWith('https://'));
        for (const u of urls) {
          const id = new URL(u).searchParams.get('v')!;
          opts?.onStdoutLine?.('[download]  40.0% of 20.00MiB at 2.00MiB/s ETA 00:06');
          opts?.onStdoutLine?.('[download]  99.0% of 20.00MiB at 2.00MiB/s ETA 00:00');
          // Audio stream starts at 0.1% after video stream hits 99% — must NOT pull progress backwards
          opts?.onStdoutLine?.('[download]   0.1% of  3.00MiB at 500KiB/s ETA 00:06');
          opts?.onStdoutLine?.('[download]  50.0% of  3.00MiB at 1.00MiB/s ETA 00:01');
          fs.writeFileSync(tmpl.replace('%(id)s', id).replace('%(ext)s', 'mp4'), Buffer.alloc(512, 0x13));
          opts?.onStdoutLine?.(`__SS_DONE__:${id}`);
          opts?.onStdoutLine?.('[download] Downloading item 2 of 4');
        }
        return { stdout: '[download] 100%', stderr: '' };
      },
    });
    assert.equal(monoRes.items.length, 130);
    for (let i = 1; i < monoEvents.length; i += 1) {
      assert.equal(
        monoEvents[i].pct >= monoEvents[i - 1].pct,
        true,
        `Progress went backwards from ${monoEvents[i - 1].pct}% to ${monoEvents[i].pct}% (${monoEvents[i].stage})`
      );
    }
    assert.equal(monoEvents.some((e) => /\d+% active/.test(e.stage)), true);
    assert.equal(monoEvents.some((e) => /2\.00MiB\/s/.test(e.stage)), true);
    assert.equal(monoEvents.some((e) => /Downloaded 0\/130 playlist items/.test(e.stage)), true);
    assert.equal(monoEvents.some((e) => /safe mode/.test(e.stage)), true);
    // Once attempt 1 succeeds, subsequent chunks reuse it directly instead of failing attempt 0 every time
    assert.equal((attemptCallsByIdx.get('bad') || 0) <= 2, true);

    // 6. Exact after_move filepath marker harvests completed MP4 even if a stale .f137.mp4 fragment sits beside it
    const spacedMediaDir = path.join(tmpDir, 'StudyStream Support Media');
    fs.mkdirSync(spacedMediaDir, { recursive: true });
    const markerEvents: Array<{ pct: number; stage: string }> = [];
    const markerRes = await executeYouTubePlaylistDownload({
      items: makeItems(2),
      folderPrefix: 'MarkerTest',
      mode: 'video',
      videoQuality: '720p',
      audioBitrate: '192k',
      audioCodec: 'mp3',
      signal: new AbortController().signal,
      onProgress: (pct, stage) => markerEvents.push({ pct, stage }),
      mediaDir: spacedMediaDir,
      authAttemptsOverride: [{ label: 'Direct', extraArgs: [] }],
      maxWorkers: 1,
      recoveryDelayMs: 0,
      runProcess: async (_bin, args, opts) => {
        const printIdx = args.indexOf('--print');
        assert.equal(args[printIdx + 1], 'after_move:__SS_DONE__:%(id)s|%(filepath)s');
        const oIdx = args.indexOf('-o');
        const tmpl = args[oIdx + 1];
        const urls = args.filter((a) => a.startsWith('https://'));
        opts?.onStderrLine?.('ERROR: transient hiccup');
        opts?.onStdoutLine?.('[download]  50.0% of 10.00MiB at 4.00MiB/s ETA 00:01');
        for (const u of urls) {
          const id = new URL(u).searchParams.get('v')!;
          const mp4Path = tmpl.replace('%(id)s', id).replace('%(ext)s', 'mp4');
          const staleFragPath = tmpl.replace('%(id)s', id).replace('%(ext)s', 'f137.mp4');
          fs.writeFileSync(mp4Path, Buffer.alloc(1024, 0x24));
          fs.writeFileSync(staleFragPath, Buffer.alloc(256, 0x99));
          opts?.onStdoutLine?.(`__SS_DONE__:${id}|${mp4Path}`);
        }
        return { stdout: '[download] 100%', stderr: '' };
      },
    });
    assert.equal(markerRes.items.length, 2);
    assert.equal(markerRes.skippedCount, 0);
    assert.equal(
      markerEvents.some((e) => /50% active/.test(e.stage) && /transient hiccup/.test(e.stage)),
      true
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('parseYouTubePlaylistHtml extracts lockupViewModel and playlistVideoRenderer playlist items', () => {
  const lockupPayload = {
    metadata: { playlistMetadataRenderer: { title: 'Learn Reactjs' } },
    header: {
      pageHeaderRenderer: {
        pageTitle: 'Learn Reactjs',
        content: {
          pageHeaderViewModel: {
            metadata: {
              contentMetadataViewModel: {
                metadataRows: [
                  {
                    metadataParts: [
                      {
                        avatarStack: {
                          avatarStackViewModel: {
                            text: { content: 'by Elzero Web School' },
                          },
                        },
                      },
                    ],
                  },
                ],
              },
            },
          },
        },
      },
    },
    contents: {
      twoColumnBrowseResultsRenderer: {
        tabs: [
          {
            tabRenderer: {
              content: {
                sectionListRenderer: {
                  contents: [
                    {
                      itemSectionRenderer: {
                        contents: [
                          {
                            lockupViewModel: {
                              contentId: 'PmZdQ4MiqwQ',
                              contentImage: {
                                thumbnailViewModel: {
                                  overlays: [
                                    {
                                      thumbnailBottomOverlayViewModel: {
                                        badges: [{ thumbnailBadgeViewModel: { text: '12:18' } }],
                                      },
                                    },
                                  ],
                                },
                              },
                              metadata: {
                                lockupMetadataViewModel: {
                                  title: { content: 'Learn Reactjs #01 - Introduction To The Course' },
                                  metadata: {
                                    contentMetadataViewModel: {
                                      metadataRows: [
                                        { metadataParts: [{ text: { content: 'Elzero Web School' } }] },
                                      ],
                                    },
                                  },
                                },
                              },
                            },
                          },
                          {
                            lockupViewModel: {
                              contentId: 'privVideo01',
                              metadata: {
                                lockupMetadataViewModel: {
                                  title: { content: '[Private video]' },
                                },
                              },
                            },
                          },
                        ],
                      },
                    },
                  ],
                },
              },
            },
          },
        ],
      },
    },
  };

  const htmlLockup = `<html><script>var ytInitialData = ${JSON.stringify(lockupPayload)};</script></html>`;
  const parsedLockup = parseYouTubePlaylistHtml(
    htmlLockup,
    'PLOORLoXkJA58',
    'https://www.youtube.com/playlist?list=PLOORLoXkJA58'
  );
  assert.ok(parsedLockup);
  assert.equal(parsedLockup.title, 'Learn Reactjs');
  assert.equal(parsedLockup.channel, 'Elzero Web School');
  assert.equal(parsedLockup.itemCount, 1);
  assert.equal(parsedLockup.items[0].id, 'PmZdQ4MiqwQ');
  assert.equal(parsedLockup.items[0].durationSeconds, 738);

  const classicPayload = {
    metadata: { playlistMetadataRenderer: { title: 'Classic Course' } },
    contents: {
      twoColumnBrowseResultsRenderer: {
        tabs: [
          {
            tabRenderer: {
              content: {
                sectionListRenderer: {
                  contents: [
                    {
                      itemSectionRenderer: {
                        contents: [
                          {
                            playlistVideoListRenderer: {
                              contents: [
                                {
                                  playlistVideoRenderer: {
                                    videoId: 'cQP8WApzIQQ',
                                    title: { runs: [{ text: 'Lecture 1' }] },
                                    shortBylineText: { runs: [{ text: 'MIT OCW' }] },
                                    lengthSeconds: '420',
                                  },
                                },
                              ],
                            },
                          },
                        ],
                      },
                    },
                  ],
                },
              },
            },
          },
        ],
      },
    },
  };

  const htmlClassic = `<html><script>var ytInitialData = ${JSON.stringify(classicPayload)};</script></html>`;
  const parsedClassic = parseYouTubePlaylistHtml(
    htmlClassic,
    'PLClassic1234',
    'https://www.youtube.com/playlist?list=PLClassic1234'
  );
  assert.ok(parsedClassic);
  assert.equal(parsedClassic.title, 'Classic Course');
  assert.equal(parsedClassic.channel, 'MIT OCW');
  assert.equal(parsedClassic.items[0].id, 'cQP8WApzIQQ');
  assert.equal(parsedClassic.items[0].durationSeconds, 420);

  // 2026 YouTube playlist with >100 videos and continuationItemViewModel token
  const manyItems = Array.from({ length: 105 }, (_, i) => ({
    lockupViewModel: {
      contentId: `vid${String(i + 1).padStart(7, '0')}`,
      metadata: {
        lockupMetadataViewModel: {
          title: { content: `Lesson ${i + 1}` },
        },
      },
    },
  }));
  const contPayload = {
    metadata: { playlistMetadataRenderer: { title: 'Long React Course' } },
    contents: {
      twoColumnBrowseResultsRenderer: {
        tabs: [
          {
            tabRenderer: {
              content: {
                sectionListRenderer: {
                  contents: [
                    {
                      itemSectionRenderer: {
                        contents: [
                          ...manyItems,
                          {
                            continuationItemViewModel: {
                              continuationCommand: {
                                innertubeCommand: {
                                  continuationCommand: { token: 'NEXT_PAGE_TOKEN_130' },
                                },
                              },
                            },
                          },
                        ],
                      },
                    },
                    {
                      continuationItemViewModel: {
                        continuationCommand: {
                          innertubeCommand: {
                            continuationCommand: { token: 'WRONG_COMMENTS_TOKEN' },
                          },
                        },
                      },
                    },
                  ],
                },
              },
            },
          },
        ],
      },
    },
  };
  const contHtml = `<html><script>"INNERTUBE_API_KEY":"TESTKEY123","INNERTUBE_CLIENT_VERSION":"2.20261222.00.00"</script><script>var ytInitialData = ${JSON.stringify(contPayload)};</script></html>`;
  const parsedCont = parseYouTubePlaylistHtmlWithContinuation(
    contHtml,
    'PLYyqC4bNbCIdSZ',
    'https://www.youtube.com/playlist?list=PLYyqC4bNbCIdSZ'
  );
  assert.ok(parsedCont);
  assert.equal(parsedCont.metadata.itemCount, 105);
  assert.equal(parsedCont.continuationToken, 'NEXT_PAGE_TOKEN_130');
  assert.equal(parsedCont.apiKey, 'TESTKEY123');
});

test('rate limiter exempts multi-GB ZIP, media file streaming, and HEAD requests from 429 limits', () => {
  assert.equal(
    isRateLimitExemptRequest({ method: 'GET', path: '/jobs/job_123/download-all' }),
    true
  );
  assert.equal(
    isRateLimitExemptRequest({ method: 'HEAD', path: '/jobs/job_123/download-all' }),
    true
  );
  assert.equal(
    isRateLimitExemptRequest({ method: 'GET', path: '/files/lesson_01.mp4' }),
    true
  );
  assert.equal(
    isRateLimitExemptRequest({ method: 'GET', path: '/desktop/bundle' }),
    true
  );
  assert.equal(
    isRateLimitExemptRequest({ method: 'POST', path: '/youtube/playlist' }),
    false
  );
  assert.equal(
    isRateLimitExemptRequest({ method: 'DELETE', path: '/files/lesson_01.mp4' }),
    false
  );

  const limiter = createRateLimiter({ windowMs: 60_000, maxRequests: 3 });
  let downloadPasses = 0;
  for (let i = 0; i < 250; i += 1) {
    let statusCode = 200;
    const req = {
      method: 'GET',
      path: '/jobs/job_abc/download-all',
      ip: '127.0.0.1',
      socket: { remoteAddress: '127.0.0.1' },
    } as never;
    const res = {
      setHeader: () => {},
      status: (c: number) => {
        statusCode = c;
        return { json: () => {} };
      },
    } as never;
    limiter(req, res, () => {
      downloadPasses += 1;
    });
    assert.equal(statusCode, 200);
  }
  assert.equal(downloadPasses, 250);

  let postBlockedStatus = 0;
  for (let i = 0; i < 4; i += 1) {
    const req = {
      method: 'POST',
      path: '/youtube/playlist',
      ip: '127.0.0.1',
      socket: { remoteAddress: '127.0.0.1' },
    } as never;
    const res = {
      setHeader: () => {},
      status: (c: number) => {
        postBlockedStatus = c;
        return { json: () => {} };
      },
    } as never;
    limiter(req, res, () => {});
  }
  assert.equal(postBlockedStatus, 429);
});

test('shouldUseDirectStreamingDownload enables direct disk streaming on desktop/localhost and Range chunks in iframes', () => {
  assert.equal(
    shouldUseDirectStreamingDownload({ isDesktop: true, hostname: '127.0.0.1', inIframe: false }),
    true
  );
  assert.equal(
    shouldUseDirectStreamingDownload({ isDesktop: false, hostname: 'localhost', inIframe: false }),
    true
  );
  assert.equal(
    shouldUseDirectStreamingDownload({
      isDesktop: false,
      hostname: 'ais-dev-example.run.app',
      inIframe: true,
    }),
    false
  );
  assert.equal(
    shouldUseDirectStreamingDownload({
      isDesktop: false,
      hostname: 'ais-dev-example.run.app',
      inIframe: false,
    }),
    false
  );
});

test('QuickTime MP4 format selector, codec rules, findTempPlaylistOutput race guard, and FFmpeg H.264/AAC repair work end-to-end', async () => {
  const fmt = buildQuickTimeMp4FormatSelector('720');
  assert.ok(fmt.startsWith('bestvideo[vcodec^=avc1][height<=720]+bestaudio[acodec^=mp4a]'));
  assert.equal(buildQuickTimeMp4SortArg('720'), 'vcodec:h264,ext:mp4:m4a,res:720');

  assert.equal(
    needsQuickTimeTranscode({ videoCodec: 'h264', audioCodec: 'aac', pixFmt: 'yuv420p' }),
    'none'
  );
  assert.equal(
    needsQuickTimeTranscode({ videoCodec: 'h264', audioCodec: 'opus', pixFmt: 'yuv420p' }),
    'audio_only'
  );
  assert.equal(
    needsQuickTimeTranscode({ videoCodec: 'vp9', audioCodec: 'opus', pixFmt: 'yuv420p' }),
    'full_h264'
  );
  assert.equal(
    needsQuickTimeTranscode({ videoCodec: 'h264', audioCodec: 'aac', pixFmt: 'yuv420p10le' }),
    'full_h264'
  );

  const os = await import('node:os');
  const { execFileSync } = await import('node:child_process');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-qt-check-'));
  try {
    // 1. Mid-mux race guard: never harvest .mp4 while .f136.mp4 or .temp.mp4 or .part exists
    const stamp = 's123';
    const vid = 'my0eypj0';
    fs.writeFileSync(path.join(tmpDir, `_pl_${stamp}_${vid}.mp4`), Buffer.alloc(1024, 1));
    fs.writeFileSync(path.join(tmpDir, `_pl_${stamp}_${vid}.f136.mp4`), Buffer.alloc(512, 2));
    assert.equal(findTempPlaylistOutput(tmpDir, stamp, vid), null);

    fs.unlinkSync(path.join(tmpDir, `_pl_${stamp}_${vid}.f136.mp4`));
    fs.writeFileSync(path.join(tmpDir, `_pl_${stamp}_${vid}.temp.mp4`), Buffer.alloc(512, 3));
    assert.equal(findTempPlaylistOutput(tmpDir, stamp, vid), null);
    // After after_move confirmation, stale temp/fragment/qt files are skipped so the finished MP4 is still harvested
    fs.writeFileSync(path.join(tmpDir, `_pl_${stamp}_${vid}.mp4.123.qt.mp4`), Buffer.alloc(2048, 4));
    const confirmedReady = findTempPlaylistOutput(tmpDir, stamp, vid, true);
    assert.ok(confirmedReady);
    assert.equal(confirmedReady?.filename, `_pl_${stamp}_${vid}.mp4`);

    fs.unlinkSync(path.join(tmpDir, `_pl_${stamp}_${vid}.temp.mp4`));
    fs.unlinkSync(path.join(tmpDir, `_pl_${stamp}_${vid}.mp4.123.qt.mp4`));
    const ready = findTempPlaylistOutput(tmpDir, stamp, vid);
    assert.ok(ready);
    assert.equal(ready?.filename, `_pl_${stamp}_${vid}.mp4`);

    // 1b. Non-destructive ffprobe fallback keeps a non-empty confirmed MP4 when ffprobe fails, while rejecting 0-byte files
    const fallbackMp4 = path.join(tmpDir, 'probe_fallback.mp4');
    fs.writeFileSync(fallbackMp4, Buffer.alloc(2048, 0x42));
    const fallbackRes = await ensureQuickTimeCompatibleMp4(fallbackMp4, {
      allowFallbackOnProbeError: true,
      runProcess: async () => {
        throw new Error('ffprobe ENOENT');
      },
    });
    assert.equal(fallbackRes.action, 'none');
    assert.equal(fallbackRes.sizeBytes, 2048);
    assert.match(fallbackRes.warning || '', /ffprobe ENOENT/);

    const emptyMp4 = path.join(tmpDir, 'empty.mp4');
    fs.writeFileSync(emptyMp4, Buffer.alloc(0));
    await assert.rejects(
      () => ensureQuickTimeCompatibleMp4(emptyMp4, { allowFallbackOnProbeError: true }),
      /0 bytes/i
    );

    // 2. Real FFmpeg VP9 + Opus in MP4 gets auto-repaired to QuickTime-compatible H.264 + AAC
    const badMp4 = path.join(tmpDir, 'vp9_opus_incompatible.mp4');
    execFileSync('ffmpeg', [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=c=blue:s=160x120:d=1',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=1',
      '-c:v',
      'libvpx-vp9',
      '-deadline',
      'realtime',
      '-c:a',
      'libopus',
      badMp4,
    ]);

    const repair = await ensureQuickTimeCompatibleMp4(badMp4);
    assert.equal(repair.action, 'full_h264');
    assert.ok(repair.sizeBytes > 0);

    const probeJson = JSON.parse(
      execFileSync('ffprobe', [
        '-v',
        'error',
        '-show_entries',
        'stream=codec_type,codec_name,pix_fmt',
        '-of',
        'json',
        badMp4,
      ]).toString('utf8')
    ) as { streams: Array<{ codec_type: string; codec_name: string; pix_fmt?: string }> };

    const vStream = probeJson.streams.find((s) => s.codec_type === 'video');
    const aStream = probeJson.streams.find((s) => s.codec_type === 'audio');
    assert.equal(vStream?.codec_name, 'h264');
    assert.equal(vStream?.pix_fmt, 'yuv420p');
    assert.equal(aStream?.codec_name, 'aac');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('playlist_download job payload persists createdCourseId and playlistTitle cleanly in SQLite', () => {
  const testId = `job_playlist_course_${Date.now()}`;
  const now = new Date().toISOString();
  try {
    saveJob({
      id: testId,
      type: 'playlist_download',
      title: 'Playlist: Learn Reactjs (84 items)',
      status: 'completed',
      progress: 100,
      stage: 'Saved 65/84 playlist items',
      source: 'https://www.youtube.com/playlist?list=PLOORLoXkJA58',
      outputFilename: 'Learn_Reactjs__01_Intro.mp4',
      outputFiles: ['Learn_Reactjs__01_Intro.mp4', 'Learn_Reactjs__02_Setup.mp4'],
      outputSizeBytes: 123456,
      payload: {
        url: 'https://www.youtube.com/playlist?list=PLOORLoXkJA58',
        createCourse: true,
        createdCourseId: 'course_playlist_123',
        playlistTitle: 'Learn Reactjs',
      },
      createdAt: now,
      updatedAt: now,
      completedAt: now,
    });

    const reloaded = getJob(testId);
    assert.ok(reloaded);
    assert.equal(reloaded?.payload.createdCourseId, 'course_playlist_123');
    assert.equal(reloaded?.payload.playlistTitle, 'Learn Reactjs');
  } finally {
    deleteJob(testId);
  }
});

test('isPrivateOrReservedIp and assertPublicResolvedHost block private/loopback/metadata DNS targets', async () => {
  assert.equal(isPrivateOrReservedIp('127.0.0.1'), true);
  assert.equal(isPrivateOrReservedIp('10.20.30.40'), true);
  assert.equal(isPrivateOrReservedIp('172.16.0.1'), true);
  assert.equal(isPrivateOrReservedIp('192.168.1.5'), true);
  assert.equal(isPrivateOrReservedIp('169.254.169.254'), true);
  assert.equal(isPrivateOrReservedIp('::1'), true);
  assert.equal(isPrivateOrReservedIp('::ffff:127.0.0.1'), true);
  assert.equal(isPrivateOrReservedIp('fe80::1'), true);
  assert.equal(isPrivateOrReservedIp('151.101.1.69'), false);
  assert.equal(isPrivateOrReservedIp('2606:4700:4700::1111'), false);

  await assert.rejects(
    () =>
      assertPublicResolvedHost('https://evil.example.com/video', async () => [
        { address: '169.254.169.254' },
      ]),
    /private or internal/i
  );

  await assert.rejects(
    () =>
      assertPublicResolvedHost('https://rebind.example.com/video', async () => [
        { address: '93.184.216.34' },
        { address: '127.0.0.1' },
      ]),
    /private or internal/i
  );

  await assert.doesNotReject(() =>
    assertPublicResolvedHost('https://vimeo.com/76979871', async () => [
      { address: '162.125.19.131' },
    ])
  );
});

test('buildPlatformDownloadAttempts skips YouTube player_client args for TikTok, Instagram, Vimeo, and Snapchat', () => {
  const tiktokAttempts = buildPlatformDownloadAttempts({
    isYouTube: false,
    platformLabel: 'TikTok',
    cookiesPath: null,
    browserMode: 'auto',
    detectedBrowsers: ['chrome'],
    isCloud: false,
  });
  assert.ok(tiktokAttempts.length >= 2);
  assert.equal(
    tiktokAttempts.some((a) => a.extraArgs.some((x) => x.includes('player_client'))),
    false
  );
  assert.equal(tiktokAttempts[0].extraArgs.length, 0);
  assert.deepEqual(tiktokAttempts[1].extraArgs, ['--cookies-from-browser', 'chrome']);

  const ytAttempts = buildPlatformDownloadAttempts({
    isYouTube: true,
    platformLabel: 'YouTube',
    cookiesPath: null,
    browserMode: 'auto',
    detectedBrowsers: ['chrome'],
    isCloud: false,
  });
  assert.equal(
    ytAttempts.some((a) => a.extraArgs.some((x) => x.includes('player_client'))),
    true
  );

  // Capped auto fallback: even with 4 browsers installed, non-YouTube tries direct + at most 1 non-Safari browser
  const manyBrowserAttempts = buildPlatformDownloadAttempts({
    isYouTube: false,
    platformLabel: 'Instagram',
    cookiesPath: null,
    browserMode: 'auto',
    detectedBrowsers: ['safari', 'chrome', 'brave', 'firefox'],
    isCloud: false,
  });
  assert.equal(manyBrowserAttempts.length, 2);
  assert.equal(manyBrowserAttempts[0].extraArgs.length, 0);
  assert.deepEqual(manyBrowserAttempts[1].extraArgs, ['--cookies-from-browser', 'chrome']);
});

test('buildUniversalSocialMp4FormatSelector prefers progressive H.264 MP4 and requireVideo rejects audio-only MP4', async () => {
  const socialSel = buildUniversalSocialMp4FormatSelector('1080');
  assert.ok(socialSel.includes('best[ext=mp4][vcodec!=?none][acodec!=?none]'));
  assert.ok(socialSel.indexOf('best[ext=mp4][vcodec!=?none][acodec!=?none]') < socialSel.indexOf('bestvideo[vcodec!=?none]'));
  assert.equal(buildVideoFormatSelector('1080', false), socialSel);
  assert.equal(buildVideoFormatSelector('1080', true), buildQuickTimeMp4FormatSelector('1080'));

  const os = await import('node:os');
  const { execFileSync } = await import('node:child_process');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-audio-only-'));
  try {
    const audioOnlyMp4 = path.join(tmpDir, 'audio_only.mp4');
    execFileSync('ffmpeg', [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=1',
      '-c:a',
      'aac',
      audioOnlyMp4,
    ]);
    await assert.rejects(
      () => ensureQuickTimeCompatibleMp4(audioOnlyMp4, { requireVideo: true }),
      /contains only audio/i
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Snapchat Spotlight helpers canonicalize URLs, allow only official hosts, and extract og:video safely', () => {
  assert.equal(
    canonicalizeSnapchatSpotlightUrl(
      'https://www.snapchat.com/@mainandaseel/spotlight/W7_EDlXWTBiXAEEniNoMPwAAYaGZnc3Fmb29xAaKahJnVAaKahEk2AAAAAA'
    ),
    'https://www.snapchat.com/spotlight/W7_EDlXWTBiXAEEniNoMPwAAYaGZnc3Fmb29xAaKahJnVAaKahEk2AAAAAA'
  );
  assert.equal(isAllowedSnapchatPageHost('www.snapchat.com'), true);
  assert.equal(isAllowedSnapchatPageHost('snapchat.com.evil.com'), false);
  assert.equal(isAllowedSnapchatMediaHost('cf-st.sc-cdn.net'), true);
  assert.equal(isAllowedSnapchatMediaHost('bolt-gcdn.sc-cdn.net'), true);
  assert.equal(isAllowedSnapchatMediaHost('169.254.169.254'), false);
  assert.equal(isAllowedSnapchatMediaHost('evil.example'), false);

  const validHtml = `
    <html><head>
      <meta property="og:title" content="اسيل في امريكا on Snapchat" />
      <meta property="og:image" content="https://www.snapchat.com/@user/preview/square.jpeg" />
      <meta property="og:video:secure_url" content="https://cf-st.sc-cdn.net/d/abc.27.IRZXSOY?a=1&amp;uc=46" />
      <meta property="og:video:width" content="540" />
      <meta property="og:video:height" content="960" />
    </head></html>`;
  const extracted = extractSnapchatSpotlightFromHtml(validHtml);
  assert.ok(extracted);
  assert.equal(extracted?.videoUrl, 'https://cf-st.sc-cdn.net/d/abc.27.IRZXSOY?a=1&uc=46');
  assert.equal(extracted?.title, 'اسيل في امريكا on Snapchat');
  assert.equal(extracted?.width, 540);
  assert.equal(extracted?.height, 960);

  // Rejects untrusted / HTTP og:video targets
  const maliciousHtml = `<meta property="og:video:secure_url" content="http://127.0.0.1/secret.mp4" />`;
  assert.equal(extractSnapchatSpotlightFromHtml(maliciousHtml), null);
  const evilHostHtml = `<meta property="og:video:secure_url" content="https://evil.example/video.mp4" />`;
  assert.equal(extractSnapchatSpotlightFromHtml(evilHostHtml), null);
});

test('resolveAllowedCorsOrigin permits Capacitor WebView origins and explicit env origins only', () => {
  assert.equal(resolveAllowedCorsOrigin('capacitor://localhost'), 'capacitor://localhost');
  assert.equal(resolveAllowedCorsOrigin('ionic://localhost'), 'ionic://localhost');
  assert.equal(resolveAllowedCorsOrigin('https://localhost'), 'https://localhost');
  assert.equal(resolveAllowedCorsOrigin('http://localhost'), 'http://localhost');
  assert.equal(
    resolveAllowedCorsOrigin('https://app.example.com', 'https://other.example.com, https://app.example.com'),
    'https://app.example.com'
  );
  assert.equal(resolveAllowedCorsOrigin('https://evil.example.com', 'https://app.example.com'), null);
  assert.equal(resolveAllowedCorsOrigin(undefined), null);
  assert.equal(isRateLimitExemptRequest({ method: 'GET', path: '/mobile/bundle' }), true);
  assert.equal(isRateLimitExemptRequest({ method: 'POST', path: '/media/upload/chunk' }), true);
  assert.equal(isRateLimitExemptRequest({ method: 'POST', path: '/media/upload/init' }), false);
});

test('resolveMediaBinaryPath prioritizes env override, system PATH, then static fallback', () => {
  assert.equal(
    resolveMediaBinaryPath({
      name: 'ffmpeg',
      envOverride: '/custom/ffmpeg',
      probe: (bin) => bin === '/custom/ffmpeg' || bin === 'ffmpeg',
      staticLoader: () => '/static/ffmpeg',
    }),
    '/custom/ffmpeg'
  );
  assert.equal(
    resolveMediaBinaryPath({
      name: 'ffmpeg',
      envOverride: '/missing/ffmpeg',
      probe: (bin) => bin === 'ffmpeg',
      staticLoader: () => '/static/ffmpeg',
    }),
    'ffmpeg'
  );
  assert.equal(
    resolveMediaBinaryPath({
      name: 'ffprobe',
      envOverride: undefined,
      probe: () => false,
      staticLoader: () => '/static/ffprobe',
    }),
    '/static/ffprobe'
  );
});

test('track-detector parses silence gaps, ignores brief mid-song pauses, and detects 3 real tracks via FFmpeg (both silence gaps & continuous mix)', async () => {
  const os = await import('node:os');
  const { execFileSync } = await import('node:child_process');
  const {
    buildTracksFromSilenceIntervals,
    detectTracksInLocalMedia,
    parseSilenceDetectOutput,
  } = await import('./track-detector.ts');

  // 1. Unit test: silence log parsing + ignoring mid-song brief pauses (< minTrackSeconds)
  const fakeLog = [
    '[silencedetect @ 0x1] silence_start: 0.0',
    '[silencedetect @ 0x1] silence_end: 3.5 | silence_duration: 3.5',
    '[silencedetect @ 0x1] silence_start: 18.0',
    '[silencedetect @ 0x1] silence_end: 19.0 | silence_duration: 1.0',
    '[silencedetect @ 0x1] silence_start: 120.0',
    '[silencedetect @ 0x1] silence_end: 122.5 | silence_duration: 2.5',
    '[silencedetect @ 0x1] silence_start: 245.0',
    '[silencedetect @ 0x1] silence_end: 247.0 | silence_duration: 2.0',
  ].join('\n');

  const intervals = parseSilenceDetectOutput(fakeLog, 360);
  assert.equal(intervals.length, 4);
  const built = buildTracksFromSilenceIntervals({
    silences: intervals,
    totalDurationSeconds: 360,
    minTrackSeconds: 45,
  });
  assert.equal(built.length, 3);
  assert.ok(built[0].startSeconds >= 2 && built[0].startSeconds <= 4);
  assert.ok(built[0].endSeconds >= 120 && built[0].endSeconds <= 121);
  assert.ok(built[1].startSeconds >= 121 && built[1].startSeconds <= 123);
  assert.ok(built[1].endSeconds >= 245 && built[1].endSeconds <= 246);
  assert.ok(built[2].startSeconds >= 246 && built[2].startSeconds <= 248);
  assert.equal(built[2].endSeconds, 360);

  // 2. Real FFmpeg end-to-end test: 3 tracks separated by 2-second silence gaps
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-track-detect-'));
  try {
    const albumWav = path.join(tmpDir, 'three_tracks_album.wav');
    execFileSync('ffmpeg', [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=22',
      '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono:d=2',
      '-f', 'lavfi', '-i', 'sine=frequency=660:duration=22',
      '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono:d=2',
      '-f', 'lavfi', '-i', 'sine=frequency=330:duration=22',
      '-filter_complex', '[0:a][1:a][2:a][3:a][4:a]concat=n=5:v=0:a=1[out]',
      '-map', '[out]',
      albumWav,
    ]);

    const silenceRes = await detectTracksInLocalMedia({
      filePath: albumWav,
      ffmpegBin: 'ffmpeg',
      totalDurationSeconds: 70,
      sensitivity: 'auto',
      minTrackSeconds: 18,
    });
    assert.equal(silenceRes.method, 'silence');
    assert.equal(silenceRes.tracks.length, 3);
    assert.ok(Math.abs(silenceRes.tracks[0].endSeconds - 22) <= 1);
    assert.ok(Math.abs(silenceRes.tracks[1].startSeconds - 24) <= 1);
    assert.ok(Math.abs(silenceRes.tracks[1].endSeconds - 46) <= 1);
    assert.ok(Math.abs(silenceRes.tracks[2].startSeconds - 48) <= 1);

    // 3. Real FFmpeg end-to-end test: continuous nonstop mix (zero silence, only timbre & dip transitions)
    const mixWav = path.join(tmpDir, 'continuous_mix.wav');
    execFileSync('ffmpeg', [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-f', 'lavfi', '-i', 'sine=frequency=130:duration=34',
      '-f', 'lavfi', '-i', 'sine=frequency=130:duration=2,volume=0.15',
      '-f', 'lavfi', '-i', 'sine=frequency=1100:duration=34',
      '-f', 'lavfi', '-i', 'sine=frequency=1100:duration=2,volume=0.15',
      '-f', 'lavfi', '-i', 'sine=frequency=180:duration=34',
      '-filter_complex', '[0:a][1:a][2:a][3:a][4:a]concat=n=5:v=0:a=1[out]',
      '-map', '[out]',
      mixWav,
    ]);

    const mixRes = await detectTracksInLocalMedia({
      filePath: mixWav,
      ffmpegBin: 'ffmpeg',
      totalDurationSeconds: 106,
      sensitivity: 'continuous',
      minTrackSeconds: 25,
    });
    assert.equal(mixRes.method, 'energy-transition');
    assert.equal(mixRes.tracks.length, 3);
    assert.ok(Math.abs(mixRes.tracks[0].endSeconds - 35) <= 4);
    assert.ok(Math.abs(mixRes.tracks[1].endSeconds - 71) <= 4);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('POST /api/media/detect-tracks completes without premature req.on(close) abort', async () => {
  const express = (await import('express')).default;
  const http = await import('node:http');
  const { execFileSync } = await import('node:child_process');
  const { createApiRouter } = await import('./routes.ts');
  const { MEDIA_DIR } = await import('./db.ts');

  const testFilename = `http_track_scan_test_${Date.now()}.wav`;
  const testPath = path.join(MEDIA_DIR, testFilename);
  let server: ReturnType<typeof http.createServer> | null = null;

  try {
    execFileSync('ffmpeg', [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=20',
      '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono:d=2',
      '-f', 'lavfi', '-i', 'sine=frequency=550:duration=20',
      '-filter_complex', '[0:a][1:a][2:a]concat=n=3:v=0:a=1[out]',
      '-map', '[out]',
      testPath,
    ]);

    const app = express();
    app.use(express.json());
    app.use('/api', createApiRouter());
    server = http.createServer(app);
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as { port: number };

    const res = await fetch(`http://127.0.0.1:${addr.port}/api/media/detect-tracks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sourceType: 'local',
        sourceFilename: testFilename,
        sensitivity: 'auto',
        minTrackSeconds: 15,
        forceAudioScan: true,
      }),
    });
    const json = (await res.json()) as {
      error?: string;
      method?: string;
      tracks?: Array<{ startSeconds: number; endSeconds: number }>;
    };
    assert.equal(res.status, 200, `Unexpected error: ${json.error || ''}`);
    assert.equal(json.method, 'silence');
    assert.equal(json.tracks?.length, 2);
  } finally {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    if (fs.existsSync(testPath)) {
      fs.unlinkSync(testPath);
    }
  }
});

test('POST /api/media/upload chunked flow assembles bytes and cleans up session', async () => {
  const express = (await import('express')).default;
  const http = await import('node:http');
  const { createApiRouter } = await import('./routes.ts');
  const { DATA_DIR, MEDIA_DIR } = await import('./db.ts');

  let server: ReturnType<typeof http.createServer> | null = null;
  let uploadedFilename: string | null = null;
  let uploadId: string | null = null;

  try {
    const app = express();
    app.use(express.json());
    app.use('/api', createApiRouter());
    server = http.createServer(app);
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as { port: number };
    const base = `http://127.0.0.1:${addr.port}/api/media/upload`;

    const part1 = Buffer.from('chunk-one-bytes-');
    const part2 = Buffer.from('chunk-two-bytes!');
    const full = Buffer.concat([part1, part2]);

    const initRes = await fetch(`${base}/init`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        filename: 'android_content_uri_pick',
        mimeType: 'video/mp4',
        sizeBytes: full.length,
      }),
    });
    const initJson = (await initRes.json()) as {
      uploadId?: string;
      chunkSizeBytes?: number;
      error?: string;
    };
    assert.equal(initRes.status, 201, `Init failed: ${initJson.error || ''}`);
    assert.equal(initJson.chunkSizeBytes, 4 * 1024 * 1024);
    assert.ok(initJson.uploadId);
    uploadId = initJson.uploadId!;

    // Upload using query params (no custom headers) just like mobile WebView client
    const c0 = await fetch(`${base}/chunk?uploadId=${uploadId}&chunkIndex=0`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
      },
      body: part1,
    });
    assert.equal(c0.status, 200);

    // Retry of chunk 0 should be idempotent
    const c0Retry = await fetch(`${base}/chunk?uploadId=${uploadId}&chunkIndex=0`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
      },
      body: part1,
    });
    assert.equal(c0Retry.status, 200);

    const c1 = await fetch(`${base}/chunk?uploadId=${uploadId}&chunkIndex=1`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
      },
      body: part2,
    });
    assert.equal(c1.status, 200);

    const doneRes = await fetch(`${base}/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ uploadId }),
    });
    const doneJson = (await doneRes.json()) as {
      filename?: string;
      sizeBytes?: number;
      error?: string;
    };
    assert.equal(doneRes.status, 201, `Complete failed: ${doneJson.error || ''}`);
    assert.ok(doneJson.filename?.endsWith('.mp4'), `Expected .mp4 suffix, got ${doneJson.filename}`);
    assert.equal(doneJson.sizeBytes, full.length);
    uploadedFilename = doneJson.filename!;

    const assembled = fs.readFileSync(path.join(MEDIA_DIR, uploadedFilename));
    assert.deepEqual(assembled, full);
    assert.equal(fs.existsSync(path.join(DATA_DIR, 'uploads', uploadId)), false);
  } finally {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    if (uploadedFilename) {
      const target = path.join(MEDIA_DIR, uploadedFilename);
      if (fs.existsSync(target)) fs.unlinkSync(target);
    }
    if (uploadId) {
      const sessionDir = path.join(DATA_DIR, 'uploads', uploadId);
      if (fs.existsSync(sessionDir)) fs.rmSync(sessionDir, { recursive: true, force: true });
    }
  }
});
