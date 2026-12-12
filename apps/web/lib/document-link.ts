// A message may use a friendly caption or a path that has since changed.
// Only opaque ids belong in the library URL. Older path links still use the file panel.
export function documentLink(
  { id, label }: { id: string; label: string },
  links: { openDocument?: (file: { id: string; path: string }) => void } | null,
) {
  const open = links?.openDocument
  return {
    open: open && /^[a-zA-Z0-9_-]+$/.test(id) ? () => open({ id, path: label }) : undefined,
    extension: label.match(/\.(mp4|mov|webm|zip)$/i)?.[1]?.toUpperCase(),
  }
}
