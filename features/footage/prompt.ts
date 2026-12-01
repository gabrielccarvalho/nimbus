const MAX_LENGTH = 1000
const RULE =
  "No real people, no recognisable characters, logos, brands or game footage, and no text."

const data = (text: string) => text.replace(/</g, "‹").replace(/>/g, "›")

export function stillPrompt({
  topic,
  visual,
}: {
  topic: string
  visual: string
}) {
  const head = `Editorial illustration for a YouTube video about ${data(topic)}: `
  const tail = `. Generic and illustrative. ${RULE}`
  const room = Math.max(0, MAX_LENGTH - head.length - tail.length)
  return `${head}${data(visual).slice(0, room)}${tail}`
}
