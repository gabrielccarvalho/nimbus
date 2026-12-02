"use client"

import * as React from "react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { StatusPill } from "@/components/ui/status-pill"
import type { Tone } from "@/components/ui/tone"
import type { PageShot, PageShotMedia } from "@/features/ai/queries"
import { chooseShotAction } from "@/features/footage/actions"
import type { FootageTier } from "@/features/footage/schema"
import { formatDuration } from "@/lib/format"
import { useMessages } from "@/lib/i18n/client"
import { cn } from "@/lib/utils"

import { aiVideo } from "./messages"

const TIER_TONES: Record<FootageTier, Tone> = {
  1: "mint",
  2: "lav",
  3: "sky",
  4: "neutral",
  5: "amber",
}

export const needsReplacing = (media: PageShotMedia) =>
  media.origin.licence === "title_card" ||
  media.origin.licence === "designed_card"

export function swapShot(
  shots: readonly PageShot[],
  shotId: string,
  assetId: string
): PageShot[] {
  return shots.map((shot) => {
    if (shot.id !== shotId) return shot
    const picked = shot.alternatives.find((alt) => alt.assetId === assetId)
    if (!picked) return shot
    return {
      ...shot,
      chosen: picked,
      alternatives: shot.alternatives.map((alt) =>
        alt === picked ? shot.chosen : alt
      ),
      edited: true,
    }
  })
}

export function useShotChoice(
  projectId: string,
  initial: readonly PageShot[] | null
) {
  const t = useMessages(aiVideo).script
  const [shots, setShots] = React.useState(initial)
  const [shown, setShown] = React.useState(initial)
  if (shown !== initial) {
    setShown(initial)
    setShots(initial)
  }

  const choose = async (shotId: string, assetId: string) => {
    const previous = shots
    if (!previous) return
    setShots(swapShot(previous, shotId, assetId))
    const result = await chooseShotAction(projectId, shotId, assetId).catch(
      () => null
    )
    if (!result?.ok) {
      setShots(previous)
      toast.error(result?.error.message ?? t.offline)
    }
  }

  return [shots, choose] as const
}

export function ShotThumb({
  media,
  className,
}: {
  media: PageShotMedia
  className?: string
}) {
  return media.kind === "still" ? (
    // eslint-disable-next-line @next/next/no-img-element -- served by the media route
    <img
      src={media.url}
      alt=""
      aria-hidden
      className={className}
      loading="lazy"
    />
  ) : (
    <video
      aria-hidden
      muted
      playsInline
      preload="metadata"
      src={`${media.url}#t=${media.startMs / 1000}`}
      className={className}
    />
  )
}

function Credit({
  text,
  url,
  className,
}: {
  text: string
  url: string | null | undefined
  className: string
}) {
  return url && URL.parse(url)?.protocol === "https:" ? (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      className={cn("truncate hover:underline", className)}
    >
      {text}
    </a>
  ) : (
    <span className={cn("truncate", className)}>{text}</span>
  )
}

export function ShotOrigin({
  media,
  id,
}: {
  media: PageShotMedia
  id?: string
}) {
  const t = useMessages(aiVideo).footage
  const { origin } = media
  const replace = needsReplacing(media)
  const title =
    origin.title ??
    (origin.sourceUrl
      ? URL.parse(origin.sourceUrl)?.hostname.replace(/^www\./, "") || null
      : null)

  return (
    <div id={id} className="grid min-w-0 gap-1.5">
      {replace ? (
        <StatusPill tone="pink">
          {origin.licence === "designed_card" ? t.designedCard : t.titleCard}
        </StatusPill>
      ) : (
        <StatusPill tone={TIER_TONES[origin.tier]}>
          {t.tier[origin.tier]}
        </StatusPill>
      )}
      {title && (
        <Credit text={title} url={origin.sourceUrl} className="text-sm" />
      )}
      {origin.channel && (
        <Credit
          text={origin.channel}
          url={origin.channelUrl}
          className="text-[13px] text-muted-foreground"
        />
      )}
      {origin.licenceName && (
        <Credit
          text={origin.licenceName}
          url={origin.licenceUrl}
          className="text-[13px] text-muted-foreground"
        />
      )}
      <p
        className={
          replace ? "text-[13px] text-pink" : "text-[13px] text-tertiary"
        }
      >
        {t.licence[origin.licence]}
      </p>
    </div>
  )
}

const thumb = "aspect-video w-full rounded-lg bg-graphite-2 object-cover"

export function FootageInspector({
  shots,
  editable,
  drafted = false,
  onChoose,
}: {
  shots: readonly PageShot[]
  editable: boolean
  drafted?: boolean
  onChoose: (shotId: string, assetId: string) => void
}) {
  const t = useMessages(aiVideo).footage
  const id = React.useId()

  return (
    <section aria-labelledby={`${id}-title`} className="grid gap-2">
      <h2 id={`${id}-title`} className="mono-label">
        {t.title}
      </h2>
      <ol className="grid gap-6">
        {shots.map((shot) => (
          <li key={shot.id} className="grid gap-3">
            <span className="font-mono text-[13px] text-muted-foreground tabular-nums">
              {formatDuration(shot.startMs)}–{formatDuration(shot.endMs)}
            </span>
            <div data-slot="shot-chosen" className="grid gap-2">
              <ShotThumb media={shot.chosen} className={thumb} />
              <ShotOrigin media={shot.chosen} />
            </div>
            {shot.youtubePending && (
              <div className="grid gap-1.5">
                <StatusPill tone="neutral">{t.pending}</StatusPill>
                <p className="text-[13px] text-tertiary">{t.pendingNote}</p>
              </div>
            )}
            {shot.alternatives.length > 0 && (
              <div className="grid gap-2">
                <h3 className="mono-label">{t.alternatives}</h3>
                <ul className="grid gap-3">
                  {shot.alternatives.map((alt) => {
                    const origin = `${id}-${shot.id}-${alt.assetId}`
                    const describedBy = editable
                      ? origin
                      : `${origin} ${id}-${shot.id}-locked`
                    return (
                      <li
                        key={alt.assetId}
                        className="grid grid-cols-[96px_minmax(0,1fr)] gap-3"
                      >
                        <ShotThumb media={alt} className={thumb} />
                        <div className="grid content-start gap-1.5">
                          <ShotOrigin media={alt} id={origin} />
                          <Button
                            variant="ghost"
                            size="sm"
                            className="w-fit"
                            aria-describedby={describedBy}
                            disabled={!editable}
                            onClick={() => onChoose(shot.id, alt.assetId)}
                          >
                            {t.use}
                          </Button>
                        </div>
                      </li>
                    )
                  })}
                </ul>
                {!editable && (
                  <p
                    id={`${id}-${shot.id}-locked`}
                    className="text-[13px] text-tertiary"
                  >
                    {drafted ? t.lockedDraft : t.locked}
                  </p>
                )}
              </div>
            )}
          </li>
        ))}
      </ol>
    </section>
  )
}
