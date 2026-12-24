// Kraing's mark: a folded manuscript book seen from the front.
export function Logo() {
  return (
    <svg viewBox="0 0 32 32" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
      <path d="M3 8 11 5v19l-8 3zM11 5l5 3v19l-5-3zM16 8l8-3v19l-8 3zM24 5l5 3v19l-5-3z" />
    </svg>
  );
}

/** The mark's name, as written beside it. */
export function BrandName() {
  return <span><span className="moul" lang="km">ក្រាំង</span><small>Kraing</small></span>;
}
