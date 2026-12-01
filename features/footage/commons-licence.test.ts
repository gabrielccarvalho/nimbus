import { describe, expect, it } from "vitest"

import { commonsLicence, plainArtist, usableImage } from "./commons-licence"

describe("commonsLicence", () => {
  it.each([
    ["cc0", "CC0", true],
    ["pd", "Public domain", true],
    ["pd-old-70", "Public domain", true],
    ["cc-by-2.0", "CC BY 2.0", true],
    ["CC-BY-4.0", "CC BY 4.0", true],
    ["cc-by-sa-3.0-ee", "CC BY-SA 3.0 ee", false],
    ["cc-by-sa-4.0", "CC BY-SA 4.0", false],
    ["cc-by-nc-sa-4.0", "CC BY-NC-SA 4.0", false],
    ["cc-by-nc-4.0", "CC BY-NC 4.0", false],
    ["cc-by-nd-4.0", "CC BY-ND 4.0", false],
    ["", "", false],
    ["gfdl", "GFDL", false],
    ["fair use", "Fair use", false],
  ])("licence %s is usable: %s", (License, LicenseShortName, ok) => {
    expect(
      commonsLicence({ License, LicenseShortName, Restrictions: "" }) !== null
    ).toBe(ok)
  })

  it("refuses an unknown licence and one with no short name", () => {
    expect(commonsLicence({})).toBeNull()
    expect(commonsLicence({ License: "cc-by-4.0" })).toBeNull()
  })

  it("refuses a file with restrictions or marked non-free", () => {
    const free = { License: "cc-by-4.0", LicenseShortName: "CC BY 4.0" }
    expect(commonsLicence({ ...free, Restrictions: "personality" })).toBeNull()
    expect(commonsLicence({ ...free, NonFree: "true" })).toBeNull()
    expect(commonsLicence({ ...free, NonFree: "false" })).not.toBeNull()
  })

  it("names the licence and keeps its link only when it is https", () => {
    expect(
      commonsLicence({
        License: "cc-by-4.0",
        LicenseShortName: " CC BY 4.0 ",
        LicenseUrl: "https://creativecommons.org/licenses/by/4.0",
      })
    ).toEqual({
      name: "CC BY 4.0",
      url: "https://creativecommons.org/licenses/by/4.0",
    })
    expect(
      commonsLicence({
        License: "pd",
        LicenseShortName: "Public domain",
        LicenseUrl: "http://example.com/pd",
      })
    ).toEqual({ name: "Public domain", url: null })
  })
})

describe("plainArtist", () => {
  it("keeps only the text and an https link of the artist", () => {
    expect(
      plainArtist(
        '<a href="//commons.wikimedia.org/wiki/User:X">Marco <b>L</b></a>'
      )
    ).toEqual({
      name: "Marco L",
      url: "https://commons.wikimedia.org/wiki/User:X",
    })
    expect(
      plainArtist('<a href="javascript:alert(1)">x</a><script>bad()</script>')
    ).toEqual({ name: "x", url: null })
  })

  it("decodes entities once, collapses whitespace and caps the name", () => {
    expect(
      plainArtist(
        '<a href="https://a.example/?a=1&amp;b=2">Ana &amp;\n  Jo&#227;o &lt;b&gt; &amp;lt;</a> from France'
      )
    ).toEqual({
      name: "Ana & João <b> &lt; from France",
      url: "https://a.example/?a=1&b=2",
    })
    expect(plainArtist("Jo<i>ão</i><br>Ana<li>Rui</li>").name).toBe(
      "João Ana Rui"
    )
    expect(plainArtist("x".repeat(300)).name).toHaveLength(200)
    expect(plainArtist("Unknown author")).toEqual({
      name: "Unknown author",
      url: null,
    })
  })

  it("drops control characters and links with credentials", () => {
    expect(
      plainArtist('<a href="https://u:p@evil.example/">Bo\u0000b‮</a>')
    ).toEqual({ name: "Bob", url: null })
  })

  it("leaves entities for surrogates and control characters undecoded", () => {
    const { name } = plainArtist("A&#xD800;B&#56320;C&#0;D&#x1f;E&#x1F600;")
    expect(name).toBe("A&#xD800;B&#56320;C&#0;D&#x1f;E😀")
    expect(name.isWellFormed()).toBe(true)
  })

  it("caps the name by UTF-16 length without splitting a pair", () => {
    const name = plainArtist(`x${"😀".repeat(150)}`).name
    expect(name).toHaveLength(199)
    expect(name.isWellFormed()).toBe(true)
  })
})

describe("usableImage", () => {
  it.each([
    ["image/jpeg", 742, 595, false],
    ["image/jpeg", 1920, 1541, false],
    ["image/jpeg", 3746, 2487, true],
    ["image/png", 1280, 720, true],
    ["image/tiff", 3746, 2487, false],
    ["image/jpeg", 8000, 2000, false],
  ])(
    "takes landscape jpeg or png at least 1280 wide: %s %i×%i",
    (mime, width, height, ok) => {
      expect(usableImage({ mime, width, height })).toBe(ok)
    }
  )
})
