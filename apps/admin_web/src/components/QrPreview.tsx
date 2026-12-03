import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Icon } from './Icons';

interface QrPreviewProps {
  payload: string;
  labName: string;
  labCode: string;
}

export const QrPreview: React.FC<QrPreviewProps> = ({ payload, labName, labCode }) => {
  const [dataUrl, setDataUrl] = useState<string>('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let active = true;
    QRCode.toDataURL(payload, {
      width: 240,
      margin: 2,
      color: {
        dark: '#232920',
        light: '#ffffff',
      },
    })
      .then((url) => {
        if (active) setDataUrl(url);
      })
      .catch(() => {
        if (active) setDataUrl('');
      });
    return () => {
      active = false;
    };
  }, [payload]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(payload);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard may be unavailable in non-HTTPS contexts
    }
  };

  const handleDownload = () => {
    if (!dataUrl) return;
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = `QR_${labCode}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  return (
    <div className="qr-card">
      {dataUrl ? (
        <img src={dataUrl} alt={`Kode QR ${labName}`} />
      ) : (
        <div
          style={{
            width: 210,
            height: 210,
            display: 'grid',
            placeItems: 'center',
            background: '#faf6eb',
            color: 'var(--muted)',
            fontSize: 12,
          }}
        >
          Menyiapkan QR...
        </div>
      )}
      <div className="qr-payload-code" title="Payload QR aktif">
        {payload}
      </div>
      <div className="qr-actions">
        <button type="button" className="button small" onClick={() => void handleCopy()}>
          {copied ? 'Tersalin' : 'Salin payload'}
        </button>
        <button
          type="button"
          className="button small"
          disabled={!dataUrl}
          onClick={handleDownload}
        >
          <Icon name="download" />
          Unduh PNG
        </button>
      </div>
    </div>
  );
};
