export type OfficialChannel = { handle: string; name: string; topics: string[] }

// Handles and topics are unverified: check each channel page before the first real run.
export const OFFICIAL_CHANNELS: readonly OfficialChannel[] = [
  {
    handle: "@RockstarGames",
    name: "Rockstar Games",
    topics: ["gta", "grand theft auto", "red dead", "rockstar"],
  },
  {
    handle: "@Nintendo",
    name: "Nintendo",
    topics: ["nintendo", "mario", "zelda", "pokemon", "switch"],
  },
  {
    handle: "@PlayStation",
    name: "PlayStation",
    topics: [
      "playstation",
      "ps5",
      "god of war",
      "spider-man",
      "the last of us",
    ],
  },
  {
    handle: "@Xbox",
    name: "Xbox",
    topics: ["xbox", "halo", "forza", "gears of war"],
  },
  {
    handle: "@Ubisoft",
    name: "Ubisoft",
    topics: ["ubisoft", "assassin's creed", "far cry"],
  },
  {
    handle: "@EA",
    name: "EA",
    topics: ["ea sports", "fifa", "fc 25", "battlefield", "the sims"],
  },
  {
    handle: "@bethesda",
    name: "Bethesda",
    topics: ["bethesda", "fallout", "elder scrolls", "doom", "starfield"],
  },
  {
    handle: "@CapcomUSA",
    name: "Capcom",
    topics: ["capcom", "resident evil", "street fighter", "monster hunter"],
  },
  {
    handle: "@riotgames",
    name: "Riot Games",
    topics: ["league of legends", "valorant", "riot"],
  },
  { handle: "@FortniteGame", name: "Fortnite", topics: ["fortnite"] },
  { handle: "@Minecraft", name: "Minecraft", topics: ["minecraft"] },
  {
    handle: "@CallofDuty",
    name: "Call of Duty",
    topics: ["call of duty", "warzone"],
  },
]

const words = (text: string) =>
  ` ${text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z\d]+/g, " ")
    .trim()} `

export function officialChannelsFor(topic: string, max = 3): OfficialChannel[] {
  const said = words(topic)
  return OFFICIAL_CHANNELS.filter((channel) =>
    channel.topics.some((name) => said.includes(words(name)))
  ).slice(0, max)
}
