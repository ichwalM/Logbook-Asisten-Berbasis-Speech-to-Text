import { BrandMark } from './BrandMark';
import { Icon } from './Icons';

export function SiteHeader({
  home = false,
  signedIn = false,
}: {
  home?: boolean;
  signedIn?: boolean;
}) {
  return (
    <header className="site-header">
      <div className="site-width site-header-inner">
        <a className="site-brand" href="/" aria-label="ICLABS Platform Presensi Terdistribusi, beranda">
          <BrandMark size={36} className="site-brand-mark" />
          <span>
            <strong>ICLABS</strong>
            <small>Presensi &amp; Logbook Terdistribusi</small>
          </span>
        </a>
        <nav className="site-nav" aria-label="Navigasi situs">
          <a href={home ? '#beranda' : '/'} aria-current={home ? 'page' : undefined}>
            Beranda
          </a>
          <a href={home ? '#arsitektur' : '/#arsitektur'}>Arsitektur</a>
          <a href={home ? '#layanan' : '/#layanan'}>Inventaris</a>
        </nav>
        {home ? (
          <a className="site-action site-action-outline" href={signedIn ? '/admin' : '/login'}>
            {signedIn ? 'Panel admin' : 'Masuk admin'} <Icon name="arrow" />
          </a>
        ) : (
          <a className="site-action site-action-outline" href="/">
            Kembali ke beranda
          </a>
        )}
      </div>
    </header>
  );
}
