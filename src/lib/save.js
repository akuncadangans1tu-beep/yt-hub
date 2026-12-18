const WRITE_CHUNK_SIZE = 4 * 1024 * 1024;

export function canSaveDirectly() {
  return typeof globalThis.showSaveFilePicker === 'function';
}

/**
 * Write an already-downloaded buffer to a user-selected file without creating
 * a second, full-size Blob. The File System Access API is available in secure
 * Chromium contexts; other browsers use the object-URL fallback in App.jsx.
 */
export async function saveBytesToDisk(data, suggestedName, picker = globalThis.showSaveFilePicker) {
  if (!(data instanceof Uint8Array) || data.byteLength === 0) {
    throw new Error('Data file kosong atau tidak valid.');
  }
  if (typeof picker !== 'function') throw new Error('Browser tidak mendukung penyimpanan langsung.');

  const handle = await picker.call(globalThis, { suggestedName });
  const writable = await handle.createWritable();
  try {
    for (let offset = 0; offset < data.byteLength; offset += WRITE_CHUNK_SIZE) {
      await writable.write(data.subarray(offset, Math.min(offset + WRITE_CHUNK_SIZE, data.byteLength)));
    }
    await writable.close();
  } catch (error) {
    try { await writable.abort(); } catch { /* The original error is more useful. */ }
    throw error;
  }
  return handle;
}
