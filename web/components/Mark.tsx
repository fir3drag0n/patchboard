// Patchboard's mark: the stem in the theme's accent, the bowl in its heading ink,
// so it reads on every theme, the e-ink ones included.

export function Mark({ className = 'pb-mark' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 300 334" aria-hidden="true" focusable="false">
      <path className="pb-mark-stem" d="M0 190.11l76.044 33.413l0 66.539c0 2.688-1.191 4.655-3.572 5.899l-64.983 33.966c-3.629 1.901-7.489 0.231-7.489-4.436l0-135.382Z" />
      <path className="pb-mark-bowl" d="M12.962 0l171.963 0c63.128 0 115.075 51.946 115.075 115.075c0 63.128-51.946 115.075-115.075 115.075l-108.882 0l-76.044-40.038l0-27.94l184.926 0c25.836 0 47.096-21.26 47.096-47.096c0-25.836-21.26-47.096-47.096-47.096l-171.963 0c-9.678 0-12.962-3.284-12.962-12.962l0-42.055c0-9.678 3.284-12.962 12.962-12.962Z" />
    </svg>
  );
}
