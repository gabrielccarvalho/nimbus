export const MAX_SHOT_THUMBS = 40

export function visibleShots(
  starts: readonly number[],
  lengths: readonly number[],
  view: { startMs: number; endMs: number },
  max = MAX_SHOT_THUMBS
) {
  const centre = (view.startMs + view.endMs) / 2
  const distance = (index: number) =>
    Math.abs(starts[index]! + lengths[index]! / 2 - centre)
  const inView = starts
    .map((_, index) => index)
    .filter(
      (index) =>
        starts[index]! < view.endMs &&
        starts[index]! + lengths[index]! > view.startMs
    )
    .sort((a, b) => distance(a) - distance(b))
  return new Set(inView.slice(0, max))
}
