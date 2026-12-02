export function brandMarkup(options: { rootPath?: string } = {}): string {
  const root = `${(options.rootPath ?? "").replace(/\/$/, "")}/`;
  return (["dark", "light"] as const)
    .map((ink) => {
      const headerSource =
        options.rootPath === undefined && typeof document !== "undefined"
          ? document
              .querySelector<HTMLImageElement>(`.site-header .brand-ink-${ink}`)
              ?.getAttribute("src")
          : null;
      const source = (
        headerSource ??
        `${root}assets/images/copperplate/vastgoed-net-${ink}-ink.svg`
      ).replace(
        /[&<>"']/g,
        (character) =>
          ({
            "&": "&amp;",
            "<": "&lt;",
            ">": "&gt;",
            '"': "&quot;",
            "'": "&#39;",
          })[character]!,
      );
      return `<img class="brand-wordmark brand-ink-${ink}" src="${source}" width="1580" height="544" alt="" decoding="async">`;
    })
    .join("");
}
