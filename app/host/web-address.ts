/** In characters. */
export const MOST_ADDRESS = 8_000;

export const isTooLong = ({ length }: string) => length > MOST_ADDRESS;

/**
 * The address as a browser takes it, in plain ASCII, so that no letter in it
 * looks like another. Or why the app opens no browser with it.
 */
export function webAddress(
  address: string,
): { address: string } | { why: string } {
  const { protocol, username, password, href } = URL.parse(address) ?? {};
  if (protocol !== "https:" || !href) {
    return { why: "This address isn't whole, so no browser can open it." };
  }
  if (username || password) {
    return {
      why: "This address holds a user's name or a password, which can make it look like another, so the app doesn't open it.",
    };
  }
  if (isTooLong(href)) return { why: TOO_LONG };
  return { address: href };
}

export const TOO_LONG = `This address is longer than ${MOST_ADDRESS.toLocaleString("en")} characters, so the app doesn't open it.`;
