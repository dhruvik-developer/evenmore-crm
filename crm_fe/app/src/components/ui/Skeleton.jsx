/**
 * Skeleton — CRM-styled content placeholder loading element.
 */
export function Skeleton({ width = '100%', height = 16, borderRadius = 6, className = '', style = {} }) {
  return (
    <div
      className={`skeleton-loader ${className}`}
      aria-hidden="true"
      style={{
        width,
        height,
        borderRadius,
        background: 'linear-gradient(90deg, var(--soft) 25%, var(--border) 50%, var(--soft) 75%)',
        backgroundSize: '200% 100%',
        animation: 'skeletonShimmer 1.5s infinite',
        ...style,
      }}
    />
  );
}

export default Skeleton;
