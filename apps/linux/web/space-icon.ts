import type { Space } from "@openox/agent/linux";
import { h, icon } from "./dom";
import { t } from "./i18n";
import { keptPagesOffered, keptPageTile, offlineStart, onCopyWiped } from "./offline-copy";

export type SpaceIcon = Pick<Space, "id" | "name" | "iconPath" | "iconRevision"> & Partial<Pick<Space, "entryPath">>;

export const useKeptArtwork = () => keptPagesOffered() && (offlineStart() || document.documentElement.hasAttribute("data-host-away"));

onCopyWiped(() => {
  for (const image of document.querySelectorAll<HTMLImageElement>("img[data-kept-artwork]")) image.replaceWith(icon("globe", image.width));
});

export function spaceIcon(space: SpaceIcon, size: number, defaultSize = size) {
  const fallback = () => icon("globe", defaultSize);
  if (!space.iconPath || !space.iconRevision) return fallback();
  const image = h("img", { className: "space-artwork", alt: "", width: size, height: size, decoding: "async" });
  const missing = () => {
    const replacement = h("span", { className: "space-artwork-fallback", title: t("spaceIconMissing") }, fallback());
    image.replaceWith(replacement);
  };
  image.addEventListener("error", missing, { once: true });
  if (space.entryPath && useKeptArtwork()) {
    image.dataset.keptArtwork = "";
    void keptPageTile(space.entryPath, { id: space.id, revision: space.iconRevision }).then(tile => {
      if (!image.isConnected) return;
      if (!tile?.mark) { missing(); return; }
      const src = URL.createObjectURL(tile.mark);
      const release = () => URL.revokeObjectURL(src);
      image.addEventListener("load", release, { once: true });
      image.addEventListener("error", release, { once: true });
      image.src = src;
    });
  } else image.src = `/api/spaces/${encodeURIComponent(space.id)}/icon?v=${encodeURIComponent(space.iconRevision)}`;
  return image;
}
