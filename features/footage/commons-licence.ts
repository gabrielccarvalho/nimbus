import { cropsClean } from "./media-args"
import { storableText } from "./schema"

export const COMMONS_FILE_WIDTH = 1920

const MAX_ARTIST_LENGTH = 200
const MAX_LICENCE_LENGTH = 100
const MIN_WIDTH = 1280
const MIN_RATIO = 1.3
const IMAGE_TYPES = ["image/jpeg", "image/png"]

// CC BY-SA stays out until someone confirms ShareAlike doesn't reach the
// published video (ADR-0116).
const REUSABLE = /^(?:cc0|pd|pd-.+|cc-by-\d.*)$/

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
}

function decodeEntities(text: string) {
  return text.replace(
    /&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z]+));/gi,
    (entity, decimal?: string, hex?: string, name?: string) => {
      if (name) return ENTITIES[name.toLowerCase()] ?? entity
      const code = decimal ? Number(decimal) : Number.parseInt(hex!, 16)
      const decodable =
        code > 0x1f && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff)
      return decodable ? String.fromCodePoint(code) : entity
    }
  )
}

function httpsLink(link: string | undefined) {
  if (!link) return null
  const absolute = link.startsWith("//") ? `https:${link}` : link
  if (!URL.canParse(absolute)) return null
  const url = new URL(absolute)
  return url.protocol === "https:" && !url.username && !url.password
    ? url.toString()
    : null
}

export function commonsLicence(
  meta: Record<string, string | undefined>
): { name: string; url: string | null } | null {
  const code = meta.License?.trim().toLowerCase() ?? ""
  const name = meta.LicenseShortName?.trim() ?? ""
  if (!REUSABLE.test(code) || !name || name.length > MAX_LICENCE_LENGTH) {
    return null
  }
  if (meta.Restrictions?.trim()) return null
  if (meta.NonFree?.trim().toLowerCase() === "true") return null
  return { name, url: httpsLink(meta.LicenseUrl?.trim()) }
}

export function plainArtist(html: string): {
  name: string
  url: string | null
} {
  const href = /<a\b[^>]*?\shref\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(html)
  const text = decodeEntities(
    html
      .replace(/<(script|style)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, "")
      .replace(/<\/?(?:br|p|div|li|tr|td|th)\b[^>]*>/gi, " ")
      .replace(/<[^>]*>/g, "")
  )
    .replace(/[\p{Cc}\p{Cf}]/gu, (char) => (/\s/.test(char) ? " " : ""))
    .replace(/\s+/g, " ")
    .trim()
  return {
    name: storableText(text, MAX_ARTIST_LENGTH),
    url: httpsLink(
      href ? decodeEntities(href[1] ?? href[2]!).trim() : undefined
    ),
  }
}

export function usableImage(info: {
  mime: string
  width: number
  height: number
}): boolean {
  const { mime, width, height } = info
  if (!IMAGE_TYPES.includes(mime) || width < MIN_WIDTH || height <= 0) {
    return false
  }
  // The file is fetched at COMMONS_FILE_WIDTH, so a panorama's crop is judged there.
  const fetchedWidth = Math.min(width, COMMONS_FILE_WIDTH)
  return (
    width / height >= MIN_RATIO &&
    cropsClean(fetchedWidth, Math.round((height * fetchedWidth) / width))
  )
}
