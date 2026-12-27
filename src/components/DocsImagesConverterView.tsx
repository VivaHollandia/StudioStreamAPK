import {
  AlertCircle,
  Download,
  FileArchive,
  FileAudio,
  FileImage,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  Layers,
  Lock,
  Maximize2,
  Minimize2,
  RotateCcw,
  Trash2,
  Unlock,
  Upload,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../lib/api';
import { downloadFileSafely, downloadJobArchiveSafely } from '../lib/download';
import { formatBytes } from '../lib/media-utils';
import type { DocumentFormat, MediaFileItem, MediaJob } from '../lib/types';
import {
  IMAGE_FORMATS,
  SPREADSHEET_FORMATS,
  TEXT_DOCUMENT_FORMATS,
} from '../lib/validation';

interface DocsImagesConverterViewProps {
  files: MediaFileItem[];
  jobs: MediaJob[];
  onJobQueued: (job: MediaJob) => void;
  onDeleteJob?: (jobId: string) => Promise<void> | void;
  onRefreshFiles: () => void;
  onOpenMediaConverter: () => void;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

type CategoryFilter = 'all' | 'spreadsheet' | 'document' | 'image';

const DOCUMENT_EXTENSIONS = new Set([
  'xlsx',
  'csv',
  'tsv',
  'json',
  'docx',
  'pdf',
  'txt',
  'md',
  'html',
  'htm',
  'png',
  'jpg',
  'jpeg',
  'webp',
  'bmp',
  'tiff',
  'tif',
  'gif',
  'ico',
  'svg',
]);

const FORMAT_DESCRIPTIONS: Record<DocumentFormat, string> = {
  xlsx: 'Excel Sheet',
  csv: 'Comma CSV',
  tsv: 'Tab TSV',
  json: 'JSON Data',
  docx: 'Word DOCX',
  pdf: 'Portable PDF',
  txt: 'Plain Text',
  md: 'Markdown',
  html: 'Web HTML',
  png: 'Lossless PNG',
  jpg: 'Compact JPG',
  webp: 'Modern WebP',
  bmp: 'Bitmap BMP',
  tiff: 'Print TIFF',
  gif: 'Static GIF',
  ico: 'App Icon',
  svg: 'Vector SVG',
};

function getFileCategory(ext: string): 'spreadsheet' | 'document' | 'image' {
  const lower = ext.toLowerCase();
  if (['xlsx', 'csv', 'tsv', 'json'].includes(lower)) return 'spreadsheet';
  if (['png', 'jpg', 'jpeg', 'webp', 'bmp', 'tiff', 'tif', 'gif', 'ico', 'svg'].includes(lower)) {
    return 'image';
  }
  return 'document';
}

function getFileIcon(ext: string) {
  const cat = getFileCategory(ext);
  if (cat === 'spreadsheet') return FileSpreadsheet;
  if (cat === 'image') return FileImage;
  return FileText;
}

async function rasterizeSvgUrlToPngFile(url: string, baseName: string): Promise<File> {
  const res = await fetch(url);
  if (!res.ok) throw new Error('Could not read SVG source file.');
  const svgText = await res.text();
  const blob = new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' });
  const objUrl = URL.createObjectURL(blob);

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not render SVG image.'));
      el.src = objUrl;
    });

    const w = Math.max(64, img.naturalWidth || 1024);
    const h = Math.max(64, img.naturalHeight || 768);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context is unavailable.');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);

    const pngBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('SVG PNG encoding failed.'))), 'image/png');
    });
    return new File([pngBlob], `${baseName}.png`, { type: 'image/png' });
  } finally {
    URL.revokeObjectURL(objUrl);
  }
}

async function renderPdfUrlToPngFiles(url: string, baseName: string): Promise<File[]> {
  const res = await fetch(url);
  if (!res.ok) throw new Error('Could not read PDF file for rendering.');
  const arrBuf = await res.arrayBuffer();

  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL(
    'pdfjs-dist/build/pdf.worker.min.mjs',
    import.meta.url
  ).toString();

  const pdf = await pdfjs.getDocument({ data: new Uint8Array(arrBuf) }).promise;
  const outFiles: File[] = [];

  for (let p = 1; p <= pdf.numPages; p += 1) {
    const page = await pdf.getPage(p);
    const viewport = page.getViewport({ scale: 2 });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas context unavailable for PDF rendering.');

    await page.render({ canvasContext: ctx, viewport, canvas }).promise;
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Canvas export failed'))), 'image/png');
    });
    const suffix = pdf.numPages > 1 ? `_page_${String(p).padStart(2, '0')}` : '';
    outFiles.push(new File([blob], `${baseName}${suffix}.png`, { type: 'image/png' }));
  }

  return outFiles;
}

export function DocsImagesConverterView({
  files,
  jobs,
  onJobQueued,
  onDeleteJob,
  onRefreshFiles,
  onOpenMediaConverter,
  onNotify,
}: DocsImagesConverterViewProps) {
  const eligibleFiles = useMemo(
    () =>
      files.filter((f) => {
        const ext = f.extension.toLowerCase();
        return DOCUMENT_EXTENSIONS.has(ext) && !f.filename.endsWith('_frame_');
      }),
    [files]
  );

  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('all');
  const [selectedFiles, setSelectedFiles] = useState<string[]>(() =>
    eligibleFiles[0] ? [eligibleFiles[0].filename] : []
  );
  const [targetFormat, setTargetFormat] = useState<DocumentFormat>('pdf');
  const [imageQuality, setImageQuality] = useState<number>(85);
  const [imageWidth, setImageWidth] = useState<string>('');
  const [imageHeight, setImageHeight] = useState<string>('');
  const [lockAspectRatio, setLockAspectRatio] = useState<boolean>(true);
  const [naturalDims, setNaturalDims] = useState<{ width: number; height: number } | null>(null);
  const [enhanceSharpness, setEnhanceSharpness] = useState<boolean>(false);
  const [imageCompress, setImageCompress] = useState<boolean>(false);
  const [imageStripMetadata, setImageStripMetadata] = useState<boolean>(true);
  const [pdfOrientation, setPdfOrientation] = useState<'auto' | 'portrait' | 'landscape'>('auto');
  const [mergeIntoSingleOutput, setMergeIntoSingleOutput] = useState<boolean>(true);
  const [capabilities, setCapabilities] = useState<{ ffmpeg: boolean; ghostscript: boolean }>({
    ffmpeg: true,
    ghostscript: true,
  });

  const [isDragOver, setIsDragOver] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [downloadingJobId, setDownloadingJobId] = useState<string | null>(null);
  const [deletingFile, setDeletingFile] = useState<string | null>(null);
  const [deletingJobId, setDeletingJobId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const hasInitializedSelectionRef = useRef(selectedFiles.length > 0);

  useEffect(() => {
    api.getDocCapabilities().then(setCapabilities).catch(() => {});
  }, []);

  useEffect(() => {
    if (!hasInitializedSelectionRef.current && eligibleFiles.length > 0) {
      hasInitializedSelectionRef.current = true;
      setSelectedFiles([eligibleFiles[0].filename]);
    }
  }, [eligibleFiles]);

  const filteredFiles = useMemo(() => {
    if (categoryFilter === 'all') return eligibleFiles;
    return eligibleFiles.filter((f) => getFileCategory(f.extension) === categoryFilter);
  }, [eligibleFiles, categoryFilter]);

  const selectedItems = useMemo(
    () => eligibleFiles.filter((f) => selectedFiles.includes(f.filename)),
    [eligibleFiles, selectedFiles]
  );

  const recentDocJobs = useMemo(
    () => jobs.filter((j) => j.type === 'doc_convert').slice(0, 8),
    [jobs]
  );

  const isTargetImage = IMAGE_FORMATS.includes(targetFormat);
  const allSelectedAreImages =
    selectedItems.length > 0 && selectedItems.every((f) => getFileCategory(f.extension) === 'image');
  const canMergeSelected =
    selectedItems.length > 1 &&
    allSelectedAreImages &&
    (targetFormat === 'pdf' || targetFormat === 'docx');

  const primarySelectedImage = useMemo(
    () => selectedItems.find((f) => getFileCategory(f.extension) === 'image') || null,
    [selectedItems]
  );

  useEffect(() => {
    if (!primarySelectedImage) {
      setNaturalDims(null);
      return;
    }
    let cancelled = false;
    const img = new Image();
    img.onload = () => {
      if (!cancelled && img.naturalWidth > 0 && img.naturalHeight > 0) {
        setNaturalDims({ width: img.naturalWidth, height: img.naturalHeight });
      }
    };
    img.onerror = () => {
      if (!cancelled) setNaturalDims(null);
    };
    img.src = primarySelectedImage.url;
    return () => {
      cancelled = true;
    };
  }, [primarySelectedImage]);

  function handleManualWidthChange(raw: string) {
    setImageWidth(raw);
    if (!lockAspectRatio || !naturalDims) return;
    if (!raw.trim()) {
      setImageHeight('');
      return;
    }
    const numW = Number(raw);
    if (Number.isFinite(numW) && numW >= 1) {
      const nextH = Math.max(16, Math.min(8000, Math.round((numW / naturalDims.width) * naturalDims.height)));
      setImageHeight(String(nextH));
    }
  }

  function handleManualHeightChange(raw: string) {
    setImageHeight(raw);
    if (!lockAspectRatio || !naturalDims) return;
    if (!raw.trim()) {
      setImageWidth('');
      return;
    }
    const numH = Number(raw);
    if (Number.isFinite(numH) && numH >= 1) {
      const nextW = Math.max(16, Math.min(8000, Math.round((numH / naturalDims.height) * naturalDims.width)));
      setImageWidth(String(nextW));
    }
  }

  function toggleFile(filename: string) {
    setSelectedFiles((prev) =>
      prev.includes(filename) ? prev.filter((f) => f !== filename) : [...prev, filename]
    );
  }

  function handleSelectPresetForSource(file: MediaFileItem) {
    const ext = file.extension.toLowerCase();
    if (ext === 'xlsx') setTargetFormat('pdf');
    else if (ext === 'docx') setTargetFormat('pdf');
    else if (ext === 'pdf') setTargetFormat('docx');
    else if (ext === 'png') setTargetFormat('png');
    else if (ext === 'jpg' || ext === 'jpeg') setTargetFormat('jpg');
    else if (ext === 'webp') setTargetFormat('webp');
    setSelectedFiles([file.filename]);
  }

  async function handleDeleteSourceFile(filename: string) {
    setDeletingFile(filename);
    setError(null);
    try {
      await api.deleteFile(filename);
      setSelectedFiles((prev) => prev.filter((name) => name !== filename));
      onRefreshFiles();
      onNotify(`Deleted ${filename}.`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : `Could not delete ${filename}.`, 'error');
    } finally {
      setDeletingFile((curr) => (curr === filename ? null : curr));
    }
  }

  async function handleDeleteDownloadJob(jobId: string) {
    setDeletingJobId(jobId);
    try {
      if (onDeleteJob) {
        await onDeleteJob(jobId);
      } else {
        await api.deleteJob(jobId);
        onNotify('Removed item from download list.');
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not delete item.', 'error');
    } finally {
      setDeletingJobId((curr) => (curr === jobId ? null : curr));
    }
  }

  async function processUploadedFileList(fileList: FileList | File[]) {
    const arr = Array.from(fileList);
    if (arr.length === 0) return;
    setError(null);
    setUploading(true);
    try {
      const res = await api.uploadDocuments(arr);
      onRefreshFiles();
      const uploadedNames = res.files.map((f) => f.filename);
      setSelectedFiles(uploadedNames);
      if (
        res.files.length > 0 &&
        res.files.every((f) => getFileCategory(f.extension) === 'image') &&
        !IMAGE_FORMATS.includes(targetFormat)
      ) {
        const firstExt = res.files[0].extension.toLowerCase();
        const normalizedExt: DocumentFormat =
          firstExt === 'jpeg'
            ? 'jpg'
            : firstExt === 'tif'
              ? 'tiff'
              : IMAGE_FORMATS.includes(firstExt as DocumentFormat)
                ? (firstExt as DocumentFormat)
                : 'png';
        setTargetFormat(normalizedExt);
      }
      onNotify(`Uploaded ${uploadedNames.length} file${uploadedNames.length > 1 ? 's' : ''} ready to convert.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      setUploading(false);
    }
  }

  async function handleConvert() {
    setError(null);
    const activeNames =
      selectedFiles.length > 0
        ? selectedFiles
        : filteredFiles[0]
          ? [filteredFiles[0].filename]
          : [];

    if (activeNames.length === 0) {
      setError('Select or upload at least one Excel, Word, PDF, text, or image file.');
      return;
    }

    const parsedW = imageWidth.trim() ? Number(imageWidth.trim()) : undefined;
    const parsedH = imageHeight.trim() ? Number(imageHeight.trim()) : undefined;
    if (parsedW !== undefined && (Number.isNaN(parsedW) || parsedW < 16 || parsedW > 8000)) {
      setError('Image width must be between 16 and 8000 pixels.');
      return;
    }
    if (parsedH !== undefined && (Number.isNaN(parsedH) || parsedH < 16 || parsedH > 8000)) {
      setError('Image height must be between 16 and 8000 pixels.');
      return;
    }

    setSubmitting(true);
    try {
      // Preprocess .svg -> PNG or client PDF -> PNG when server lacks Ghostscript
      const preparedNames: string[] = [];
      for (const name of activeNames) {
        const fileObj = eligibleFiles.find((f) => f.filename === name);
        const ext = fileObj?.extension.toLowerCase() || '';

        if (ext === 'svg' && (isTargetImage || targetFormat === 'pdf' || targetFormat === 'docx') && targetFormat !== 'svg') {
          const pngFile = await rasterizeSvgUrlToPngFile(
            fileObj!.url,
            name.replace(/\.svg$/i, '')
          );
          const up = await api.uploadDocuments([pngFile]);
          preparedNames.push(up.files[0].filename);
          onRefreshFiles();
        } else if (ext === 'pdf' && isTargetImage && targetFormat !== 'svg' && !capabilities.ghostscript) {
          const pagePngs = await renderPdfUrlToPngFiles(
            fileObj!.url,
            name.replace(/\.pdf$/i, '')
          );
          const up = await api.uploadDocuments(pagePngs);
          up.files.forEach((f) => preparedNames.push(f.filename));
          onRefreshFiles();
        } else {
          preparedNames.push(name);
        }
      }

      if (canMergeSelected && mergeIntoSingleOutput) {
        const res = await api.convertDocument({
          sourceFilename: preparedNames[0],
          sourceFilenames: preparedNames,
          targetFormat,
          imageQuality,
          imageWidth: parsedW,
          imageHeight: parsedH,
          imageUpscaleFactor: 1,
          imageEnhanceSharpness: enhanceSharpness,
          imageCompress,
          imageStripMetadata,
          pdfOrientation,
          mergeIntoSingleOutput: true,
        });
        onJobQueued(res.job);
        onNotify(`Merged ${preparedNames.length} images → ${targetFormat.toUpperCase()}`);
      } else if (preparedNames.length === 1) {
        const res = await api.convertDocument({
          sourceFilename: preparedNames[0],
          targetFormat,
          imageQuality,
          imageWidth: parsedW,
          imageHeight: parsedH,
          imageUpscaleFactor: 1,
          imageEnhanceSharpness: enhanceSharpness,
          imageCompress,
          imageStripMetadata,
          pdfOrientation,
          mergeIntoSingleOutput: false,
        });
        onJobQueued(res.job);
        onNotify(
          imageCompress
            ? `Compressing ${preparedNames[0]} → ${targetFormat.toUpperCase()}`
            : `Converting ${preparedNames[0]} → ${targetFormat.toUpperCase()}`
        );
      } else {
        const res = await api.batchConvertDocuments(
          preparedNames.map((sourceFilename) => ({
            sourceFilename,
            targetFormat,
            imageQuality,
            imageWidth: parsedW,
            imageHeight: parsedH,
            imageUpscaleFactor: 1,
            imageEnhanceSharpness: enhanceSharpness,
            imageCompress,
            imageStripMetadata,
            pdfOrientation,
            mergeIntoSingleOutput: false,
          }))
        );
        res.jobs.forEach(onJobQueued);
        onNotify(`Queued ${res.jobs.length} files for conversion to ${targetFormat.toUpperCase()}.`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start conversion.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDownloadOutput(job: MediaJob) {
    if (!job.outputFilename) return;
    setDownloadingJobId(job.id);
    try {
      const saved = await downloadFileSafely(
        `/api/files/${encodeURIComponent(job.outputFilename)}?download=1`,
        job.outputFilename
      );
      onNotify(`Saved ${saved.filename} (${formatBytes(saved.sizeBytes)}).`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Download failed.', 'error');
    } finally {
      setDownloadingJobId((curr) => (curr === job.id ? null : curr));
    }
  }

  async function handleDownloadZip(jobId: string) {
    setDownloadingJobId(`${jobId}:zip`);
    try {
      const saved = await downloadJobArchiveSafely(jobId);
      onNotify(`Saved ${saved.filename} (${saved.fileCount} files).`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'ZIP archive download failed.', 'error');
    } finally {
      setDownloadingJobId((curr) => (curr === `${jobId}:zip` ? null : curr));
    }
  }

  return (
    <div className="space-y-6 min-w-0">
      {/* Header + Cross-Navigation Tab Switcher */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 min-w-0">
        <div className="min-w-0">
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white">
            Documents, Excel, PDF &amp; Images
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Convert Excel spreadsheets, Word documents, PDFs, text/Markdown/HTML, and images across formats in one place.
          </p>
        </div>

        <div
          role="tablist"
          aria-label="Converter suite switcher"
          className="flex flex-wrap sm:inline-flex items-center gap-1 p-1 rounded-xl bg-slate-200/70 dark:bg-slate-800/90 w-full sm:w-auto max-w-full"
        >
          <button
            role="tab"
            type="button"
            aria-selected={false}
            onClick={onOpenMediaConverter}
            className="flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 px-3 py-2 sm:py-1.5 text-xs font-semibold rounded-lg text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap cursor-pointer"
          >
            <FileAudio className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            Audio &amp; Video
          </button>
          <button
            role="tab"
            type="button"
            aria-selected={true}
            className="flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 px-3 py-2 sm:py-1.5 text-xs font-semibold rounded-lg bg-white dark:bg-slate-950 text-slate-900 dark:text-white shadow-sm whitespace-nowrap cursor-pointer"
          >
            <Layers className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            Docs, Excel &amp; Images
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 sm:gap-6 min-w-0">
        {/* Left: Source Upload, Drag-and-Drop & Library Picker */}
        <div className="lg:col-span-5 min-w-0 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-4 sm:p-6 space-y-4">
          <div className="flex flex-wrap sm:flex-nowrap items-start sm:items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                Source Files ({selectedFiles.length} selected)
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Upload local files or pick starter templates below.
              </p>
            </div>
            <label className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap shrink-0">
              <Upload className="w-3.5 h-3.5" aria-hidden="true" />
              {uploading ? 'Uploading...' : 'Upload Files'}
              <input
                type="file"
                multiple
                accept=".xlsx,.csv,.tsv,.json,.docx,.pdf,.txt,.md,.html,.htm,.png,.jpg,.jpeg,.webp,.bmp,.tiff,.tif,.gif,.ico,.svg"
                onChange={(e) => {
                  if (e.target.files) void processUploadedFileList(e.target.files);
                  e.target.value = '';
                }}
                className="sr-only"
              />
            </label>
          </div>

          {/* Drag-and-drop dropzone */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragOver(true);
            }}
            onDragLeave={() => setIsDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragOver(false);
              if (e.dataTransfer.files?.length) {
                void processUploadedFileList(e.dataTransfer.files);
              }
            }}
            className={`px-4 py-3 rounded-xl border border-dashed text-center text-xs transition-colors ${
              isDragOver
                ? 'border-blue-500 bg-blue-50/70 dark:bg-blue-950/30 text-blue-700 dark:text-blue-300'
                : 'border-slate-300 dark:border-slate-700 text-slate-500 dark:text-slate-400'
            }`}
          >
            Drag &amp; drop Excel, Word, PDF, Text, or Image files here (multi-file supported)
          </div>

          {/* Category Filter Buttons */}
          <div className="flex flex-wrap items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800/80">
            {(
              [
                ['all', 'All'],
                ['spreadsheet', 'Excel & Data'],
                ['document', 'Word, PDF & Text'],
                ['image', 'Images'],
              ] as const
            ).map(([cat, label]) => (
              <button
                key={cat}
                type="button"
                onClick={() => setCategoryFilter(cat)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  categoryFilter === cat
                    ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {filteredFiles.length === 0 ? (
            <div className="py-8 text-center border border-dashed border-slate-200 dark:border-slate-800 rounded-xl space-y-2">
              <FolderOpen className="w-6 h-6 mx-auto text-slate-400" aria-hidden="true" />
              <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
                No files in this category yet
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Upload a document or switch filter to All.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-[340px] overflow-y-auto">
              {filteredFiles.map((file) => {
                const checked = selectedFiles.includes(file.filename);
                const Icon = getFileIcon(file.extension);
                const isImg = getFileCategory(file.extension) === 'image' && file.extension !== 'ico';
                return (
                  <div
                    key={file.filename}
                    className={`py-2.5 px-2 flex items-center justify-between gap-3 rounded-lg transition-colors ${
                      checked ? 'bg-blue-50/70 dark:bg-blue-950/30' : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                    }`}
                  >
                    <label className="flex items-center gap-3 min-w-0 flex-1 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleFile(file.filename)}
                        className="rounded border-slate-300 text-blue-600"
                      />
                      {isImg ? (
                        <img
                          src={file.url}
                          alt={file.filename}
                          referrerPolicy="no-referrer"
                          className="w-8 h-8 rounded object-cover border border-slate-200 dark:border-slate-700 shrink-0 bg-slate-100 dark:bg-slate-800"
                        />
                      ) : (
                        <div className="w-8 h-8 rounded bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-blue-600 dark:text-blue-400 shrink-0">
                          <Icon className="w-4 h-4" aria-hidden="true" />
                        </div>
                      )}
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-slate-900 dark:text-white truncate">
                          {file.filename}
                        </p>
                        <p className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                          {file.extension.toUpperCase()} · {formatBytes(file.sizeBytes)}
                        </p>
                      </div>
                    </label>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleSelectPresetForSource(file)}
                        className="text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:underline whitespace-nowrap cursor-pointer"
                      >
                        Quick Pick
                      </button>
                      <button
                        type="button"
                        disabled={deletingFile === file.filename}
                        onClick={() => void handleDeleteSourceFile(file.filename)}
                        aria-label={`Delete file ${file.filename}`}
                        title={`Delete ${file.filename}`}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 disabled:opacity-50 transition-colors cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Right: Any-to-Any Format Selector & Options */}
        <div className="lg:col-span-7 min-w-0 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-4 sm:p-6 space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                Target Output Format
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Convert Excel, Word, PDF, Text, or Images into any format below.
              </p>
            </div>
            <div className="sm:w-52">
              <label htmlFor="doc-target-select" className="sr-only">
                Target Output Format
              </label>
              <select
                id="doc-target-select"
                value={targetFormat}
                onChange={(e) => setTargetFormat(e.target.value as DocumentFormat)}
                className="w-full px-3 py-2 text-xs font-semibold rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
              >
                <optgroup label="Excel & Spreadsheets">
                  {SPREADSHEET_FORMATS.map((fmt) => (
                    <option key={fmt} value={fmt}>
                      {fmt.toUpperCase()} — {FORMAT_DESCRIPTIONS[fmt]}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="Word, PDF & Text">
                  {TEXT_DOCUMENT_FORMATS.map((fmt) => (
                    <option key={fmt} value={fmt}>
                      {fmt.toUpperCase()} — {FORMAT_DESCRIPTIONS[fmt]}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="Images">
                  {IMAGE_FORMATS.map((fmt) => (
                    <option key={fmt} value={fmt}>
                      {fmt.toUpperCase()} — {FORMAT_DESCRIPTIONS[fmt]}
                    </option>
                  ))}
                </optgroup>
              </select>
            </div>
          </div>

          {/* Interactive Format Buttons Grouped Cleanly */}
          <div className="space-y-4">
            {[
              { group: 'Excel & Data', items: SPREADSHEET_FORMATS },
              { group: 'Word, PDF & Text', items: TEXT_DOCUMENT_FORMATS },
              { group: 'Images', items: IMAGE_FORMATS },
            ].map((section) => (
              <div key={section.group} className="space-y-2">
                <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                  {section.group}
                </p>
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-2">
                  {section.items.map((fmt) => {
                    const active = targetFormat === fmt;
                    return (
                      <button
                        key={fmt}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setTargetFormat(fmt)}
                        className={`px-3 py-2 text-left rounded-xl border transition-colors cursor-pointer ${
                          active
                            ? 'bg-blue-600 border-blue-600 text-white'
                            : 'bg-slate-50 dark:bg-slate-950 border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-200 hover:border-blue-400'
                        }`}
                      >
                        <span className="block font-mono text-xs font-bold uppercase">
                          .{fmt}
                        </span>
                        <span
                          className={`block text-[11px] truncate ${
                            active ? 'text-blue-100' : 'text-slate-500 dark:text-slate-400'
                          }`}
                        >
                          {FORMAT_DESCRIPTIONS[fmt]}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>

          {/* Contextual Conversion Settings */}
          <div className="pt-4 border-t border-slate-100 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {(targetFormat === 'pdf' || isTargetImage) && (
              <div className={targetFormat === 'pdf' ? 'sm:col-span-2' : ''}>
                <label
                  htmlFor="doc-pdf-orientation"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  Page Layout (PDF)
                </label>
                <select
                  id="doc-pdf-orientation"
                  value={pdfOrientation}
                  onChange={(e) =>
                    setPdfOrientation(e.target.value as 'auto' | 'portrait' | 'landscape')
                  }
                  className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
                >
                  <option value="auto">Auto (Wide tables Landscape)</option>
                  <option value="portrait">Portrait (A4)</option>
                  <option value="landscape">Landscape (A4)</option>
                </select>
              </div>
            )}

            {(isTargetImage || allSelectedAreImages) && targetFormat !== 'ico' && (
              <div className="sm:col-span-2 lg:col-span-3 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-4 space-y-4">
                {/* Manual Image Upscale & Resize (Width × Height in px) */}
                <div className="space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-1.5">
                        <Maximize2 className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" aria-hidden="true" />
                        <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                          Image Upscale &amp; Resize (Manual Width &amp; Height)
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                        Enter exact pixel dimensions (16–8,000 px) for Lanczos upscaling or resizing, or leave blank to keep original size.
                      </p>
                    </div>
                    {naturalDims && (
                      <div className="text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 px-2.5 py-1 rounded-lg self-start sm:self-auto shrink-0">
                        Original: {naturalDims.width} × {naturalDims.height} px
                        {primarySelectedImage ? ` · ${formatBytes(primarySelectedImage.sizeBytes)}` : ''}
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-end gap-2">
                    <div className="flex-1 min-w-[120px]">
                      <label
                        htmlFor="doc-img-width"
                        className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1"
                      >
                        Width (px)
                      </label>
                      <input
                        id="doc-img-width"
                        type="number"
                        min={16}
                        max={8000}
                        placeholder={naturalDims ? String(naturalDims.width) : 'Auto'}
                        value={imageWidth}
                        onChange={(e) => handleManualWidthChange(e.target.value)}
                        className="w-full px-3 py-2 text-xs font-mono tabular-nums rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                      />
                    </div>

                    <button
                      type="button"
                      onClick={() => setLockAspectRatio((prev) => !prev)}
                      title={
                        lockAspectRatio
                          ? 'Aspect ratio locked — click to enter independent width & height'
                          : 'Aspect ratio unlocked — click to lock proportions'
                      }
                      aria-pressed={lockAspectRatio}
                      className={`inline-flex items-center gap-1 px-2.5 py-2 text-xs font-semibold rounded-xl border transition-colors cursor-pointer shrink-0 ${
                        lockAspectRatio
                          ? 'border-blue-300 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300'
                          : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      {lockAspectRatio ? (
                        <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                      ) : (
                        <Unlock className="w-3.5 h-3.5" aria-hidden="true" />
                      )}
                      <span className="hidden sm:inline">{lockAspectRatio ? 'Locked' : 'Free'}</span>
                    </button>

                    <div className="flex-1 min-w-[120px]">
                      <label
                        htmlFor="doc-img-height"
                        className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1"
                      >
                        Height (px)
                      </label>
                      <input
                        id="doc-img-height"
                        type="number"
                        min={16}
                        max={8000}
                        placeholder={naturalDims ? String(naturalDims.height) : 'Auto'}
                        value={imageHeight}
                        onChange={(e) => handleManualHeightChange(e.target.value)}
                        className="w-full px-3 py-2 text-xs font-mono tabular-nums rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                      />
                    </div>

                    {(imageWidth || imageHeight) && (
                      <button
                        type="button"
                        onClick={() => {
                          setImageWidth('');
                          setImageHeight('');
                        }}
                        title="Reset to original image dimensions"
                        className="inline-flex items-center gap-1 px-2.5 py-2 text-xs font-semibold rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0"
                      >
                        <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                        Reset
                      </button>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] text-slate-500 dark:text-slate-400 mr-1">
                      Quick sizes:
                    </span>
                    {[
                      { label: 'HD 1280×720', w: 1280, h: 720 },
                      { label: 'Full HD 1920×1080', w: 1920, h: 1080 },
                      { label: 'QHD 2560×1440', w: 2560, h: 1440 },
                      { label: '4K 3840×2160', w: 3840, h: 2160 },
                    ].map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() => {
                          setLockAspectRatio(false);
                          setImageWidth(String(preset.w));
                          setImageHeight(String(preset.h));
                          setEnhanceSharpness(true);
                        }}
                        className="px-2 py-1 text-[11px] font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:border-blue-400 hover:text-blue-600 dark:hover:text-blue-400 cursor-pointer"
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>

                  <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={enhanceSharpness}
                      onChange={(e) => setEnhanceSharpness(e.target.checked)}
                      className="rounded border-slate-300 text-blue-600"
                    />
                    <span>Sharpen edges &amp; fine details after upscaling/resizing</span>
                  </label>
                </div>

                {/* Compress Image Section */}
                {isTargetImage && (
                  <div className="pt-3.5 border-t border-slate-200/80 dark:border-slate-800 space-y-3">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <label className="inline-flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={imageCompress}
                          onChange={(e) => {
                            const next = e.target.checked;
                            setImageCompress(next);
                            if (next && imageQuality > 80) {
                              setImageQuality(75);
                            }
                          }}
                          className="rounded border-slate-300 text-blue-600"
                        />
                        <Minimize2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                        <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                          Compress Image (Reduce File Size)
                        </span>
                      </label>

                      {imageCompress && (
                        <div
                          role="group"
                          aria-label="Compression strength presets"
                          className="flex flex-wrap items-center gap-1 p-1 rounded-lg bg-slate-200/70 dark:bg-slate-800/90 max-w-full"
                        >
                          {[
                            { label: 'Balanced (75%)', q: 75 },
                            { label: 'Strong (55%)', q: 55 },
                            { label: 'Maximum (35%)', q: 35 },
                          ].map((preset) => {
                            const active = imageQuality === preset.q;
                            return (
                              <button
                                key={preset.label}
                                type="button"
                                onClick={() => setImageQuality(preset.q)}
                                className={`px-2.5 py-1 text-[11px] font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                                  active
                                    ? 'bg-white dark:bg-slate-950 text-emerald-600 dark:text-emerald-400 shadow-xs'
                                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                                }`}
                              >
                                {preset.label}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
                      <div>
                        <label
                          htmlFor="doc-img-quality"
                          className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1 tabular-nums"
                        >
                          {imageCompress
                            ? `Compression Quality (${imageQuality}%) — lower = smaller file`
                            : `Export Quality (${imageQuality}%)`}
                        </label>
                        <input
                          id="doc-img-quality"
                          type="range"
                          min={10}
                          max={100}
                          step={5}
                          value={imageQuality}
                          onChange={(e) => setImageQuality(Number(e.target.value))}
                          className="w-full accent-blue-600"
                        />
                      </div>

                      <div className="space-y-1">
                        <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={imageStripMetadata}
                            onChange={(e) => setImageStripMetadata(e.target.checked)}
                            className="rounded border-slate-300 text-blue-600"
                          />
                          <span>Strip EXIF &amp; camera metadata</span>
                        </label>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          {imageCompress
                            ? targetFormat === 'png'
                              ? 'Uses smart PNG palette optimization + max deflate compression.'
                              : `Optimizes ${targetFormat.toUpperCase()} encoding & strips metadata for smaller files.`
                            : 'Enable Compress Image to aggressively shrink PNG, JPG, WebP, or TIFF file sizes.'}
                        </p>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

            {canMergeSelected && (
              <div className="sm:col-span-3">
                <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={mergeIntoSingleOutput}
                    onChange={(e) => setMergeIntoSingleOutput(e.target.checked)}
                    className="rounded border-slate-300 text-blue-600"
                  />
                  <span>
                    Combine all {selectedItems.length} selected images into a single multi-page{' '}
                    {targetFormat.toUpperCase()} file
                  </span>
                </label>
              </div>
            )}
          </div>

          {error && (
            <div
              role="alert"
              className="flex items-start gap-2.5 p-3.5 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          <div className="pt-4 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-4">
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Converted files are saved directly to your workspace and ready for instant download.
            </p>
            <button
              type="button"
              disabled={submitting}
              onClick={() => void handleConvert()}
              className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold rounded-xl bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {submitting
                ? 'Converting...'
                : canMergeSelected && mergeIntoSingleOutput
                  ? `Merge ${selectedFiles.length} Images → ${targetFormat.toUpperCase()}`
                  : selectedFiles.length > 1
                    ? `Batch Convert ${selectedFiles.length} Files → ${targetFormat.toUpperCase()}`
                    : `Convert to ${targetFormat.toUpperCase()}`}
            </button>
          </div>
        </div>
      </div>

      {/* Live Document & Image Conversion Results */}
      <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-6 space-y-4">
        <div className="flex items-center justify-between gap-4">
          <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
            Converted Documents &amp; Images ({recentDocJobs.length})
          </h2>
        </div>

        {recentDocJobs.length === 0 ? (
          <p className="text-xs text-slate-500 dark:text-slate-400 py-4">
            No document or image conversions run in this session yet. Pick a sample file above (such as{' '}
            <code className="font-mono">sample_study_schedule.xlsx</code> or{' '}
            <code className="font-mono">sample_syllabus.pdf</code>) and click Convert.
          </p>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {recentDocJobs.map((job) => {
              const hasMulti = Boolean(job.outputFiles && job.outputFiles.length > 1);
              return (
                <div
                  key={job.id}
                  className="py-3 first:pt-0 last:pb-0 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="min-w-0 space-y-0.5">
                    <p className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                      {job.title}
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                      {job.status} · {job.progress}% · {job.stage}
                      {job.outputSizeBytes ? ` · ${formatBytes(job.outputSizeBytes)}` : ''}
                    </p>
                    {job.error && (
                      <p className="text-xs text-red-600 dark:text-red-400">{job.error}</p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {job.status === 'completed' && job.outputFilename && (
                      <>
                        <button
                          type="button"
                          disabled={downloadingJobId === job.id}
                          onClick={() => void handleDownloadOutput(job)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" aria-hidden="true" />
                          {downloadingJobId === job.id
                            ? 'Downloading...'
                            : `Download ${hasMulti ? 'Page 1' : job.outputFilename.split('.').pop()?.toUpperCase()}`}
                        </button>
                        {hasMulti && (
                          <button
                            type="button"
                            disabled={downloadingJobId === `${job.id}:zip`}
                            onClick={() => void handleDownloadZip(job.id)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap cursor-pointer"
                          >
                            <FileArchive className="w-3.5 h-3.5" aria-hidden="true" />
                            {downloadingJobId === `${job.id}:zip`
                              ? 'Packing ZIP...'
                              : `Download All (${job.outputFiles?.length} ZIP)`}
                          </button>
                        )}
                      </>
                    )}
                    <button
                      type="button"
                      disabled={deletingJobId === job.id}
                      onClick={() => void handleDeleteDownloadJob(job.id)}
                      aria-label={`Delete ${job.title} from download list`}
                      title="Delete from download list"
                      className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 disabled:opacity-50 transition-colors cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
