import {
  createContext,
  type ReactNode,
  use,
  useCallback,
  useSyncExternalStore,
} from "react";
import { InLink, Link, type Shown, ShownLinks } from "./markdown-links.tsx";
import type { Picture, Pictures } from "./pictures.ts";
import type { FileTarget } from "./state/address.ts";

export const ShownPictures = createContext<Pictures | undefined>(undefined);

/** An image that the app has, or its text and a link to it. */
export function MarkdownImage(props: {
  address: string;
  alt: string;
  children: ReactNode;
}) {
  const { address, alt, children } = props;
  const target = (use(ShownLinks) as Shown).targetOf(address);
  const isInLink = use(InLink);
  switch (target.kind) {
    case "file":
      return (
        <FileImage file={target.file} alt={alt}>
          {children}
        </FileImage>
      );
    case "refused":
      return <Missing why={target.why}>{children}</Missing>;
    case "web":
      return isInLink ? (
        <span className="picture">{children}</span>
      ) : (
        <Link
          address={address}
          note="An image from the internet, which isn't loaded: "
        >
          {children}
        </Link>
      );
  }
}

function FileImage(props: {
  file: FileTarget["file"];
  alt: string;
  children: ReactNode;
}) {
  const { alt, children } = props;
  const { repository, path } = props.file;
  const picture = usePicture(repository, path);
  switch (picture.state) {
    case "reading":
      return <span className="picture">{children}</span>;
    case "failed":
      return <Missing why={picture.why}>{children}</Missing>;
    case "shown":
      return (
        <img
          src={picture.url}
          width={picture.width}
          height={picture.height}
          alt={alt}
          draggable={false}
        />
      );
  }
}

function usePicture(repository: string, path: string): Picture {
  const pictures = use(ShownPictures) as Pictures;
  const show = useCallback(
    (onChange: () => void) => pictures.show({ repository, path }, onChange),
    [pictures, repository, path],
  );
  return useSyncExternalStore(show, () => pictures.of({ repository, path }));
}

function Missing({ why, children }: { why: string; children: ReactNode }) {
  return (
    <span className="picture">
      {children} ({why})
    </span>
  );
}
