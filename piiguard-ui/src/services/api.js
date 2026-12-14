const API_BASE = import.meta.env.VITE_API_BASE_URL || '';

function apiUrl(path) {
  return `${API_BASE}${path}`;
}

async function parseError(res) {
  try {
    const data = await res.json();
    if (data?.detail) {
      return typeof data.detail === 'string' ? data.detail : JSON.stringify(data.detail);
    }
  } catch {
    // ignore JSON parse failures
  }
  return `HTTP ${res.status} ${res.statusText}`;
}

export async function checkBackendHealth() {
  const res = await fetch(apiUrl('/api/health'));
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export async function uploadImage(file) {
  const formData = new FormData();
  formData.append('file', file);
  const res = await fetch(apiUrl('/api/images/upload'), {
    method: 'POST',
    body: formData,
  });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export function getOriginalImageUrl(imageId) {
  return apiUrl(`/api/images/${encodeURIComponent(imageId)}/original`);
}

export async function runDetection(imageId, options = {}) {
  const res = await fetch(apiUrl(`/api/images/${encodeURIComponent(imageId)}/detect`), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(options),
  });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export async function getDetections(imageId) {
  const res = await fetch(apiUrl(`/api/images/${encodeURIComponent(imageId)}/detections`));
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export async function redactImage(imageId, payload) {
  const res = await fetch(apiUrl(`/api/images/${encodeURIComponent(imageId)}/redact`), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export async function downloadSanitizedPng(imageId, filename = 'piiguard-sanitized.png') {
  const res = await fetch(apiUrl(`/api/images/${encodeURIComponent(imageId)}/export`));
  if (!res.ok) throw new Error(await parseError(res));
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export async function deleteImageSession(imageId) {
  const res = await fetch(apiUrl(`/api/images/${encodeURIComponent(imageId)}`), {
    method: 'DELETE',
  });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}
