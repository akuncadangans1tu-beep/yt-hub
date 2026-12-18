export function formatBytes(value) {
  const bytes = Number(value);
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const amount = bytes / (1024 ** index);
  return `${amount >= 10 || index === 0 ? amount.toFixed(0) : amount.toFixed(1)} ${units[index]}`;
}

export function formatDuration(value) {
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds < 0) return '';
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainder = Math.floor(seconds % 60);
  return hours
    ? `${hours}:${String(minutes).padStart(2, '0')}:${String(remainder).padStart(2, '0')}`
    : `${minutes}:${String(remainder).padStart(2, '0')}`;
}

export function formatDate(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'short', year: 'numeric' }).format(date);
}

export function formatUploadDate(value) {
  const text = String(value || '');
  if (!/^\d{8}$/.test(text)) return '';
  return formatDate(`${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6, 8)}`);
}

export function cleanInfo(info) {
  if (!info) return null;
  const thumbnails = Array.isArray(info.thumbnails)
    ? info.thumbnails
      .filter((item) => item?.url)
      .slice(-12)
      .map((item) => ({ url: item.url, width: item.width, height: item.height }))
    : [];
  return {
    id: info.id,
    title: info.title || 'Untitled video',
    webpage_url: info.webpage_url || info.original_url,
    uploader: info.uploader || info.channel,
    channel: info.channel,
    duration: info.duration,
    thumbnail: info.thumbnail || thumbnails.at(-1)?.url,
    thumbnails,
    description: typeof info.description === 'string' ? info.description.slice(0, 5000) : '',
    upload_date: info.upload_date,
    view_count: info.view_count,
    formats: Array.isArray(info.formats)
      ? info.formats.map((item) => ({
        format_id: item.format_id,
        format_note: item.format_note,
        ext: item.ext,
        width: item.width,
        height: item.height,
        fps: item.fps,
        vcodec: item.vcodec,
        acodec: item.acodec,
        filesize: item.filesize,
        filesize_approx: item.filesize_approx,
        tbr: item.tbr,
        protocol: item.protocol,
      }))
      : [],
  };
}

export function qualityOptions(info, kind = 'video') {
  if (kind === 'audio') return [
    { value: 'best', label: 'Kualitas terbaik' },
  ];
  const heights = [...new Set((info?.formats || [])
    .map((format) => Number(format.height))
    .filter((height) => Number.isFinite(height) && height > 0))]
    .sort((a, b) => b - a);
  return [
    { value: 'best', label: 'Terbaik · satu file' },
    ...heights.slice(0, 6).map((height) => ({ value: String(height), label: `${height}p` })),
  ];
}

export function localFileUrl(jobId, file) {
  const relative = String(file.path || file.name)
    .split('/')
    .map(encodeURIComponent)
    .join('/');
  return `/api/files/${encodeURIComponent(jobId)}/${relative}`;
}

export function errorMessage(error) {
  if (!error) return 'Terjadi kesalahan yang tidak dikenal.';
  if (typeof error === 'string') return error;
  return error.message || 'Terjadi kesalahan yang tidak dikenal.';
}
