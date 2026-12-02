"use client"

import {
  ArrowArcLeftIcon,
  ArrowClockwiseIcon,
  SidebarSimpleIcon,
} from "@phosphor-icons/react"
import type { Route } from "next"
import Link from "next/link"
import { useRouter } from "next/navigation"
import * as React from "react"
import { toast } from "sonner"

import { useSetPageShortcuts } from "@/components/app-shell/page-shortcuts"
import { isEditableTarget } from "@/components/app-shell/use-hotkey"
import { useWide } from "@/components/app-shell/use-wide"
import { IconAction } from "@/components/projects/icon-action"
import { useProjectEvents } from "@/components/projects/use-project-events"
import { Alert, AlertAction, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Kbd } from "@/components/ui/kbd"
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet"
import { Spinner } from "@/components/ui/spinner"
import { StatusPill } from "@/components/ui/status-pill"
import { Textarea } from "@/components/ui/textarea"
import { backToAnglesAction, startAiVideoAction } from "@/features/ai/actions"
import type { AiProjectPage } from "@/features/ai/queries"
import {
  AI_DRAFT_STEPS,
  AI_MAX_SEARCH_TERMS,
  AI_NARRATION_MAX,
  AI_ON_SCREEN_TEXT_MAX,
  AI_VISUAL_MAX,
  aiPageFor,
  briefVoice,
  type Scene,
} from "@/features/ai/schema"
import {
  lengthVerdict,
  mergeTooLong,
  narrationMs,
  scriptProblem,
  splitScene,
} from "@/features/ai/script"
import type { ProjectSnapshot } from "@/features/pipeline/snapshot"
import { useLocale, useMessages } from "@/lib/i18n/client"
import { common } from "@/lib/i18n/common"
import { translateError } from "@/lib/i18n/errors"
import { formatDuration } from "@/lib/format"

import { AiProgress } from "./ai-progress"
import { AiProjectHeader } from "./ai-project-header"
import { FootageInspector, useShotChoice } from "./footage-inspector"
import { aiVideo } from "./messages"
import { useScriptEdit, type ScenePatch } from "./use-script-edit"
import { VoicePicker } from "./voice-picker"
import { VoiceoverDock } from "./voiceover-dock"

const parseTerms = (text: string) =>
  text
    .split(",")
    .map((term) => term.trim())
    .filter(Boolean)

const primaryKbd = "bg-black/8 text-primary-foreground/70 inset-ring-black/10"

export function ScriptEditor({ data }: { data: AiProjectPage }) {
  const router = useRouter()
  const snapshot = useProjectEvents(data.snapshot)
  const project = {
    ...data.project,
    status: snapshot.status,
    failedStep: snapshot.failedStep,
  }
  const t = useMessages(aiVideo).script
  // Saving an edit writes a new script row, so only a new Claude script starts the editor over.
  const [draftOf, setDraftOf] = React.useState(data.script?.id)
  if (data.script?.origin === "claude" && data.script.id !== draftOf) {
    setDraftOf(data.script.id)
  }
  // Only a Go watched on this page ends in the editor, not a visit to a draft's script.
  const drafting = AI_DRAFT_STEPS.some((step) => step === snapshot.status)
  const [watched, setWatched] = React.useState(drafting)
  if (drafting && !watched) setWatched(true)
  const draftUrl =
    data.draftClipId &&
    aiPageFor(snapshot.status, snapshot.failedStep) === "draft"
      ? (`/projects/${data.project.id}/clips/${data.draftClipId}` as Route)
      : null
  React.useEffect(() => {
    if (watched && snapshot.status === "ready_for_review" && draftUrl) {
      router.replace(draftUrl)
    }
  }, [watched, snapshot.status, draftUrl, router])

  if (snapshot.status === "scripting" || !data.script) {
    return (
      <>
        <AiProjectHeader
          project={project}
          tab="script"
          hasScript={data.script !== null}
          actions={
            <Button variant="ghost" disabled>
              <ArrowArcLeftIcon data-icon="inline-start" aria-hidden />
              {t.changeAngle}
            </Button>
          }
          primary={
            <Button variant="primary" disabled>
              {t.go}
              <Kbd aria-hidden className={primaryKbd}>
                ⌘↵
              </Kbd>
            </Button>
          }
        />
        <div className="flex flex-1 flex-col px-[max(20px,2.5vw)] pt-8 pb-18 max-md:pt-6">
          <AiProgress
            snapshot={snapshot}
            hasAngles={(data.research?.angles.length ?? 0) > 0}
          />
        </div>
      </>
    )
  }

  return (
    <ScriptWorkspace
      key={draftOf}
      data={data}
      script={data.script}
      project={project}
      snapshot={snapshot}
      draftUrl={draftUrl}
    />
  )
}

function ScriptWorkspace({
  data,
  script,
  project,
  snapshot,
  draftUrl,
}: {
  data: AiProjectPage
  script: NonNullable<AiProjectPage["script"]>
  project: AiProjectPage["project"]
  snapshot: ProjectSnapshot
  draftUrl: Route | null
}) {
  const router = useRouter()
  const locale = useLocale()
  const t = useMessages(aiVideo).script
  const shared = common[locale]
  const wide = useWide()
  const [drawer, setDrawer] = React.useState(false)
  const [pending, startTransition] = React.useTransition()
  const { status } = snapshot
  const { language, lengthMinutes } = project.brief
  const edit = useScriptEdit({
    projectId: project.id,
    initial: script.scenes,
    version: script.version,
    language,
    editable: status === "awaiting_script" && !pending,
  })
  const { scenes, selected, saveState, stale } = edit
  const editable = status === "awaiting_script" && !stale && !pending
  const voiceOpen =
    (status === "awaiting_script" ||
      (status === "failed" && snapshot.failedStep === "voicing")) &&
    !pending
  const { voiceover } = data
  const [shots, chooseShot] = useShotChoice(project.id, data.shots)
  const narrations = React.useRef(new Map<string, HTMLTextAreaElement>())
  const [caret, setCaret] = React.useState<{ id: string; at: number } | null>(
    null
  )

  const problem = scriptProblem(scenes, language, {
    maxMinutes: data.goMaxMinutes,
  })
  const error = typeof saveState === "object" ? saveState.error : null
  const canGo =
    status === "awaiting_script" &&
    data.voiceAvailable &&
    !stale &&
    (typeof saveState === "string" || saveState.retryable) &&
    problem === null &&
    data.aiVideosLeft !== 0 &&
    !pending

  const current = scenes[selected]
  const sceneShots = shots?.filter((shot) => shot.sceneId === current?.id) ?? []
  const caretAt = current && caret?.id === current.id ? caret.at : null
  const canSplit =
    editable &&
    current !== undefined &&
    caretAt !== null &&
    splitScene(scenes, selected, caretAt).length > scenes.length
  const tooLong = mergeTooLong(scenes, selected)
  const canMerge = editable && selected < scenes.length - 1 && !tooLong

  const splitAtCaret = () => {
    if (!editable || !current) return
    const at = narrations.current.get(current.id)?.selectionStart ?? caretAt
    if (at === null) return
    if (splitScene(scenes, selected, at).length > scenes.length) {
      edit.split(selected, at)
    }
  }
  const merge = () => {
    if (canMerge) edit.merge(selected)
  }
  const move = (to: number) => {
    if (editable && to >= 0 && to < scenes.length) edit.move(selected, to)
  }
  const remove = () => {
    if (editable && scenes.length > 1) edit.remove(selected)
  }
  const selectFromDock = (index: number) => {
    edit.select(index)
    const scene = scenes[index]
    if (!scene) return
    narrations.current
      .get(scene.id)
      ?.closest("li")
      ?.scrollIntoView({ block: "center" })
  }

  const go = () => {
    if (!canGo) return
    startTransition(async () => {
      const version = await edit.flush()
      if (version === null) return
      const result = await startAiVideoAction(project.id, version).catch(
        () => null
      )
      if (!result?.ok) {
        toast.error(result?.error.message ?? t.offline)
        return
      }
      router.refresh()
    })
  }

  const changeAngle = () =>
    startTransition(async () => {
      await edit.flush()
      const result = await backToAnglesAction(project.id).catch(() => null)
      if (!result?.ok) {
        toast.error(result?.error.message ?? t.offline)
        return
      }
      router.push(`/ai/${project.id}/research`)
    })

  useSetPageShortcuts(
    React.useMemo(
      () => [
        { keys: ["⌥", "S"], label: t.split },
        { keys: ["⌥", "M"], label: t.merge },
        { keys: ["⌥", "↑"], label: t.moveUp },
        { keys: ["⌥", "↓"], label: t.moveDown },
        { keys: ["⌥", "⌫"], label: t.remove },
        { keys: ["⌘", "Z"], label: t.undo },
        { keys: ["⇧", "⌘", "Z"], label: t.redo },
        { keys: ["⌘", "↵"], label: draftUrl ? t.openDraft : t.go },
        ...(voiceover ? [{ keys: ["Space"], label: t.playPause }] : []),
      ],
      [t, voiceover, draftUrl]
    )
  )

  const onKey = React.useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented) return
    if (document.querySelector("[role=dialog], [role=alertdialog]")) return
    const mod = event.metaKey || event.ctrlKey
    if (mod && !event.altKey && event.key === "Enter") {
      event.preventDefault()
      if (draftUrl) router.push(draftUrl)
      else go()
      return
    }
    if (!editable) return
    // These keys also edit text natively, so inside a field they stay the field's.
    const typing = isEditableTarget(event.target)
    if (mod && !event.altKey && event.code === "KeyZ") {
      if (typing) return
      event.preventDefault()
      if (event.shiftKey) edit.redo()
      else edit.undo()
      return
    }
    if (!event.altKey || mod || event.shiftKey) return
    // Matched on code: Option on macOS turns the key into another character.
    const action = {
      KeyS: splitAtCaret,
      KeyM: merge,
      ...(!typing && {
        ArrowUp: () => move(selected - 1),
        ArrowDown: () => move(selected + 1),
        Backspace: remove,
      }),
    }[event.code]
    if (!action) return
    event.preventDefault()
    action()
  })

  React.useEffect(() => {
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])

  const targetMs = lengthMinutes * 60_000
  const verdict = lengthVerdict(edit.estimateMs, targetMs)
  const gap = formatDuration(Math.abs(edit.estimateMs - targetMs))
  const showProgress = status !== "awaiting_script"
  const mergeReason =
    selected >= scenes.length - 1
      ? t.mergeLast
      : tooLong === "narration"
        ? t.mergeNarration
        : tooLong === "visual"
          ? t.mergeVisual
          : null

  const inspector = (
    <>
      <div className="grid gap-6 p-[22px]">
        <section aria-labelledby="script-voice" className="grid gap-2">
          <h2 id="script-voice" className="mono-label">
            {t.voice}
          </h2>
          <VoicePicker
            projectId={project.id}
            language={language}
            value={briefVoice(project.brief)}
            disabled={!voiceOpen}
          />
          <p className="text-[13px] text-tertiary">{t.voiceHint}</p>
        </section>
        {sceneShots.length > 0 && (
          <FootageInspector
            shots={sceneShots}
            editable={data.shotsEditable && !pending}
            drafted={draftUrl !== null}
            onChoose={(shotId, assetId) => void chooseShot(shotId, assetId)}
          />
        )}
        <section aria-labelledby="script-length" className="grid gap-2">
          <h2 id="script-length" className="mono-label">
            {t.length}
          </h2>
          <p className="font-mono text-[15px] tabular-nums">
            {t.ofTarget(
              formatDuration(edit.estimateMs),
              formatDuration(targetMs)
            )}
          </p>
          <div className="flex items-center gap-2">
            {verdict === "on_target" ? (
              <StatusPill tone="mint">{t.onTarget}</StatusPill>
            ) : (
              <StatusPill tone="amber">
                {verdict === "over" ? t.over(gap) : t.under(gap)}
              </StatusPill>
            )}
            <span className="text-[13px] text-muted-foreground">
              {t.sceneCount(scenes.length)}
            </span>
          </div>
        </section>
        {status === "awaiting_script" && !stale && current && (
          <section aria-labelledby="script-selected" className="grid gap-2">
            <h2 id="script-selected" className="mono-label">
              {t.selected(selected + 1)}
            </h2>
            <div className="grid gap-1">
              <SceneAction
                label={t.split}
                keys="⌥S"
                shortcut="Alt+S"
                disabled={!canSplit}
                onClick={splitAtCaret}
                reason={canSplit ? null : t.splitHint}
              />
              <SceneAction
                label={t.merge}
                keys="⌥M"
                shortcut="Alt+M"
                disabled={!canMerge}
                onClick={merge}
                reason={mergeReason}
              />
              <SceneAction
                label={t.moveUp}
                keys="⌥↑"
                shortcut="Alt+ArrowUp"
                disabled={!editable || selected === 0}
                onClick={() => move(selected - 1)}
              />
              <SceneAction
                label={t.moveDown}
                keys="⌥↓"
                shortcut="Alt+ArrowDown"
                disabled={!editable || selected >= scenes.length - 1}
                onClick={() => move(selected + 1)}
              />
              <SceneAction
                label={t.remove}
                keys="⌥⌫"
                shortcut="Alt+Backspace"
                disabled={!editable || scenes.length <= 1}
                onClick={remove}
                reason={scenes.length <= 1 ? t.removeLast : null}
              />
            </div>
          </section>
        )}
      </div>
      {status === "awaiting_script" && (
        <p
          className={
            problem
              ? "mt-auto px-[22px] py-3.5 text-[13px] text-pink shadow-[inset_0_1px_0_var(--hair)]"
              : "mt-auto px-[22px] py-3.5 text-[13px] text-tertiary shadow-[inset_0_1px_0_var(--hair)]"
          }
        >
          {problem
            ? translateError(problem, locale)
            : data.aiVideosLeft === null
              ? t.footerNoLimit
              : data.aiVideosLeft === 0
                ? t.noneLeft
                : t.footer(data.aiVideosLeft)}
        </p>
      )}
    </>
  )

  return (
    <>
      <AiProjectHeader
        project={project}
        tab="script"
        hasScript
        state={
          (status === "awaiting_script" || error) && (
            <>
              <span aria-hidden>·</span>
              <span
                data-testid="save-state"
                role="status"
                title={error ?? undefined}
                className={error ? "truncate text-pink" : undefined}
              >
                {error ??
                  (saveState === "saved" ? shared.saved : shared.saving)}
              </span>
            </>
          )
        }
        actions={
          <>
            <Button
              variant="ghost"
              disabled={status !== "awaiting_script" || pending}
              onClick={changeAngle}
            >
              <ArrowArcLeftIcon data-icon="inline-start" aria-hidden />
              {t.changeAngle}
            </Button>
            {!wide && (
              <IconAction
                label={t.details}
                side="bottom"
                aria-expanded={drawer}
                onClick={() => setDrawer(true)}
              >
                <SidebarSimpleIcon mirrored aria-hidden />
              </IconAction>
            )}
          </>
        }
        primary={
          draftUrl ? (
            <Button
              variant="primary"
              nativeButton={false}
              render={<Link href={draftUrl} />}
              aria-keyshortcuts="Meta+Enter"
            >
              {t.openDraft}
              <Kbd aria-hidden className={primaryKbd}>
                ⌘↵
              </Kbd>
            </Button>
          ) : (
            <Button
              variant="primary"
              disabled={!canGo}
              onClick={go}
              aria-keyshortcuts="Meta+Enter"
            >
              {pending && <Spinner data-icon="inline-start" />}
              {t.go}
              <Kbd aria-hidden className={primaryKbd}>
                ⌘↵
              </Kbd>
            </Button>
          )
        }
      />

      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col gap-6 overflow-y-auto px-[max(20px,2.5vw)] pt-8 pb-18 max-md:pt-6">
          {showProgress && (
            <AiProgress
              snapshot={snapshot}
              hasAngles={(data.research?.angles.length ?? 0) > 0}
            />
          )}
          {stale && error && (
            <Alert>
              <AlertDescription className="pe-24">{error}</AlertDescription>
              <AlertAction>
                <Button size="sm" onClick={() => window.location.reload()}>
                  <ArrowClockwiseIcon data-icon="inline-start" aria-hidden />
                  {t.reload}
                </Button>
              </AlertAction>
            </Alert>
          )}
          {status === "awaiting_script" && !data.voiceAvailable && (
            <Alert>
              <AlertDescription>{t.voiceMissing}</AlertDescription>
            </Alert>
          )}
          <ol aria-label={t.scenes} className="grid max-w-[760px]">
            {scenes.map((scene, index) => (
              <SceneRow
                key={scene.id}
                scene={scene}
                index={index}
                language={language}
                selected={index === selected}
                editable={editable}
                onSelect={() => edit.select(index)}
                onChange={(patch) => edit.update(index, patch)}
                onCaret={(at) => setCaret({ id: scene.id, at })}
                narrationRef={(node) => {
                  if (node) narrations.current.set(scene.id, node)
                  else narrations.current.delete(scene.id)
                }}
              />
            ))}
          </ol>
        </div>

        {wide ? (
          <aside
            aria-label={t.details}
            className="flex w-[340px] shrink-0 flex-col overflow-y-auto shadow-[inset_1px_0_0_var(--hair)]"
          >
            {inspector}
          </aside>
        ) : (
          <Sheet open={drawer} onOpenChange={setDrawer}>
            <SheetContent
              side="right"
              className="w-[340px] max-w-full gap-0 bg-night pt-10 data-[side=right]:sm:max-w-[340px]"
            >
              <SheetTitle className="sr-only">{t.details}</SheetTitle>
              {inspector}
            </SheetContent>
          </Sheet>
        )}
      </div>
      {voiceover && (
        <VoiceoverDock
          src={voiceover.url}
          durationMs={voiceover.durationMs}
          scenes={voiceover.scenes}
          shots={shots ?? undefined}
          selected={selected}
          onSelect={selectFromDock}
        />
      )}
    </>
  )
}

function SceneAction({
  label,
  keys,
  shortcut,
  reason,
  ...props
}: React.ComponentProps<typeof Button> & {
  label: string
  keys: string
  shortcut: string
  reason?: string | null
}) {
  return (
    <>
      <Button
        variant="ghost"
        className="justify-between"
        aria-keyshortcuts={shortcut}
        {...props}
      >
        {label}
        <Kbd aria-hidden>{keys}</Kbd>
      </Button>
      {reason && (
        <p className="px-3 pb-1 text-[13px] text-tertiary">{reason}</p>
      )}
    </>
  )
}

function SceneRow({
  scene,
  index,
  language,
  selected,
  editable,
  onSelect,
  onChange,
  onCaret,
  narrationRef,
}: {
  scene: Scene
  index: number
  language: AiProjectPage["project"]["brief"]["language"]
  selected: boolean
  editable: boolean
  onSelect: () => void
  onChange: (patch: ScenePatch) => void
  onCaret: (at: number) => void
  narrationRef: (node: HTMLTextAreaElement | null) => void
}) {
  const t = useMessages(aiVideo).script
  const id = `scene-${scene.id}`
  const trackCaret = (event: React.SyntheticEvent<HTMLTextAreaElement>) =>
    onCaret(event.currentTarget.selectionStart)

  return (
    <li
      data-selected={selected || undefined}
      onFocus={onSelect}
      onClick={onSelect}
      className="grid gap-4 rounded-[14px] px-4 py-5 shadow-[inset_0_-1px_0_var(--hair)] data-selected:shadow-none data-selected:inset-ring-2 data-selected:inset-ring-foreground"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="mono-label">{t.scene(index + 1)}</span>
        <span className="font-mono text-[13px] text-muted-foreground tabular-nums">
          {formatDuration(narrationMs(scene.narration, language))}
        </span>
      </div>
      <Field>
        <FieldLabel htmlFor={`${id}-narration`}>{t.narration}</FieldLabel>
        <Textarea
          ref={narrationRef}
          id={`${id}-narration`}
          value={scene.narration}
          readOnly={!editable}
          maxLength={AI_NARRATION_MAX}
          rows={3}
          onChange={(event) => {
            onChange({ narration: event.target.value })
            onCaret(event.target.selectionStart)
          }}
          onSelect={trackCaret}
          onFocus={trackCaret}
        />
      </Field>
      <div className="grid gap-4 md:grid-cols-2">
        <Field>
          <FieldLabel htmlFor={`${id}-visual`}>{t.visual}</FieldLabel>
          <Input
            id={`${id}-visual`}
            value={scene.visual}
            readOnly={!editable}
            maxLength={AI_VISUAL_MAX}
            onChange={(event) => onChange({ visual: event.target.value })}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor={`${id}-terms`}>{t.searchTerms}</FieldLabel>
          <SearchTermsInput
            id={`${id}-terms`}
            terms={scene.searchTerms}
            readOnly={!editable}
            onTermsChange={(searchTerms) => onChange({ searchTerms })}
          />
        </Field>
      </div>
      <Field>
        <FieldLabel htmlFor={`${id}-text`}>{t.onScreenText}</FieldLabel>
        <Input
          id={`${id}-text`}
          value={scene.onScreenText ?? ""}
          readOnly={!editable}
          maxLength={AI_ON_SCREEN_TEXT_MAX}
          onChange={(event) =>
            onChange({ onScreenText: event.target.value || undefined })
          }
        />
      </Field>
    </li>
  )
}

function SearchTermsInput({
  terms,
  onTermsChange,
  ...props
}: Omit<React.ComponentProps<typeof Input>, "value" | "onChange"> & {
  terms: string[]
  onTermsChange: (terms: string[]) => void
}) {
  const [draft, setDraft] = React.useState(terms.join(", "))
  const [shown, setShown] = React.useState(terms)
  if (shown !== terms) {
    setShown(terms)
    if (JSON.stringify(parseTerms(draft)) !== JSON.stringify(terms)) {
      setDraft(terms.join(", "))
    }
  }
  return (
    <Input
      {...props}
      value={draft}
      aria-invalid={terms.length > AI_MAX_SEARCH_TERMS || undefined}
      onChange={(event) => {
        setDraft(event.target.value)
        onTermsChange(parseTerms(event.target.value))
      }}
    />
  )
}
