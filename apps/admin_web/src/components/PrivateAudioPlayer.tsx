import React, { useEffect, useState } from 'react';
import type { AdminApiClient } from '../api/client';
import { formatBytes } from '../utils/format';
import { Icon } from './Icons';

interface AudioPlayerProps {
  api: AdminApiClient;
  logbookId: string;
  contentType?: string | null;
  sizeBytes?: number | null;
}

export const PrivateAudioPlayer: React.FC<AudioPlayerProps> = ({
  api,
  logbookId,
  contentType,
  sizeBytes,
}) => {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [filename, setFilename] = useState<string>(`logbook_${logbookId}.m4a`);

  useEffect(() => {
    return () => {
      if (audioUrl) URL.revokeObjectURL(audioUrl);
    };
  }, [audioUrl]);

  useEffect(() => {
    // Reset when switching logbook
    setAudioUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
    setError(null);
  }, [logbookId]);

  const loadAudio = async (): Promise<{ url: string; name: string } | null> => {
    if (audioUrl) return { url: audioUrl, name: filename };
    setLoading(true);
    setError(null);
    try {
      const res = await api.fetchLogbookAudioBlob(logbookId);
      const url = URL.createObjectURL(res.blob);
      setAudioUrl(url);
      setFilename(res.filename);
      return { url, name: res.filename };
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat audio privat.');
      return null;
    } finally {
      setLoading(false);
    }
  };

  const handleDownload = async () => {
    const loaded = await loadAudio();
    if (!loaded) return;
    const a = document.createElement('a');
    a.href = loaded.url;
    a.download = loaded.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  return (
    <div className="audio-box">
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 12 }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 650 }}>
          <Icon name="audio" />
          Rekaman suara privat
        </span>
        <span className="mono" style={{ color: 'var(--muted)' }}>
          {contentType || 'audio/mp4'} · {formatBytes(sizeBytes)}
        </span>
      </div>

      {error && (
        <div className="alert error" style={{ marginBottom: 0 }}>
          {error}
        </div>
      )}

      {audioUrl ? (
        <audio controls src={audioUrl} preload="metadata" />
      ) : null}

      <div className="audio-actions">
        {!audioUrl && (
          <button
            type="button"
            className="button small primary"
            disabled={loading}
            onClick={() => void loadAudio()}
          >
            <Icon name="audio" />
            {loading ? 'Memuat audio...' : 'Putar rekaman'}
          </button>
        )}
        <button
          type="button"
          className="button small"
          disabled={loading}
          onClick={() => void handleDownload()}
        >
          <Icon name="download" />
          Unduh audio
        </button>
      </div>
    </div>
  );
};
