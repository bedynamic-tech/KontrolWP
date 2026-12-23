/** The addresses typed into the submit box: one per line, blanks and repeats dropped. */
export function parseIndexNowUrls(text: string): string[] {
  return [...new Set(text.split(/\s+/).filter(Boolean))].map((line) =>
    /^(https?:\/\/|\/)/i.test(line) ? line : /^[^/]+\.[a-z]{2,}(\/|$)/i.test(line) ? `https://${line}` : `/${line}`,
  );
}

/** What IndexNow's answer means. Null is a submission the site sent without waiting for one. */
export function indexNowResult(status: number | null): { ok: boolean; text: string } {
  switch (status) {
    case null:
      return { ok: true, text: "Sent." };
    case 200:
      return { ok: true, text: "Accepted." };
    case 202:
      return { ok: true, text: "Received; the key is being checked." };
    case 0:
      return { ok: false, text: "IndexNow could not be reached." };
    case 403:
      return { ok: false, text: "Refused: search engines could not confirm the key file." };
    case 422:
      return { ok: false, text: "Refused: the addresses do not match the site." };
    case 429:
      return { ok: false, text: "Refused: IndexNow is limiting submissions from this server. Try again later." };
    default:
      return { ok: false, text: `IndexNow answered with status ${status}.` };
  }
}
