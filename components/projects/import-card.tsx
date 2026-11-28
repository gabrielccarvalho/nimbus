"use client"

import { LinkIcon, UploadSimpleIcon } from "@phosphor-icons/react"
import { useRouter } from "next/navigation"
import * as React from "react"
import { toast } from "sonner"

import { languageLabel, languageOptions } from "@/components/settings/languages"
import { settings } from "@/components/settings/messages"
import { SELECTORS } from "@/components/settings/settings-fields"
import { Button } from "@/components/ui/button"
import { Dropzone, DropzoneTrigger } from "@/components/ui/dropzone"
import { FieldError } from "@/components/ui/field"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Spinner } from "@/components/ui/spinner"
import { isYouTubeUrl } from "@/features/downloads/url"
import { importFromUrlAction } from "@/features/downloads/actions"
import type { ImportOptions, SelectorMode } from "@/features/projects/schema"
import { formatBytes } from "@/lib/format"
import { useLocale } from "@/lib/i18n/client"
import { common } from "@/lib/i18n/common"

import { notifyPending, useNimbusExtension } from "./nimbus-extension"
import { overview } from "./messages/overview"
import { ACCEPT, UploadProgress, useRecordingUpload } from "./project-uploader"

const DEFAULT = "default"

function OptionSelect({
  id,
  label,
  items,
  value,
  onChange,
}: {
  id: string
  label: string
  items: { value: string; label: string }[]
  value: string
  onChange: (value: string) => void
}) {
  return (
    <span className="inline-flex items-center">
      <label htmlFor={id} className="text-[13px] text-tertiary">
        {label}
      </label>
      <Select
        items={items}
        value={value}
        onValueChange={(next) => onChange(next ?? DEFAULT)}
      >
        <SelectTrigger
          id={id}
          size="sm"
          className="h-7 gap-1 px-2 text-foreground inset-ring-0 data-[size=sm]:h-7 data-[size=sm]:bg-transparent data-[size=sm]:ps-2 data-[size=sm]:pe-1.5 data-[size=sm]:hover:bg-glass"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {items.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </span>
  )
}

function ExtensionPrompt({
  chromeUrl,
  firefoxUrl,
}: {
  chromeUrl?: string
  firefoxUrl?: string
}) {
  const { status } = useNimbusExtension()
  const t = overview[useLocale()].importCard.extension
  if (status === "unsupported") {
    return <p className="text-[13px] text-tertiary">{t.unsupported}</p>
  }
  if (status !== "missing") return null
  return (
    <p className="text-[13px] text-tertiary">
      {t.install}
      {[
        [t.chrome, chromeUrl],
        [t.firefox, firefoxUrl],
      ].map(
        ([label, href]) =>
          href && (
            <React.Fragment key={label}>
              {" · "}
              <a
                href={href}
                target="_blank"
                rel="noreferrer"
                className="font-medium text-foreground underline underline-offset-3"
              >
                {label}
              </a>
            </React.Fragment>
          )
      )}
    </p>
  )
}

export function ImportCard({
  maxBytes,
  defaults,
  claudeAvailable,
  extension,
}: {
  maxBytes: number
  defaults: { language: string; selectorMode: SelectorMode }
  claudeAvailable: boolean
  extension?: { chromeUrl?: string; firefoxUrl?: string }
}) {
  const router = useRouter()
  const [options, setOptions] = React.useState<ImportOptions>({})
  const [url, setUrl] = React.useState("")
  const [error, setError] = React.useState<string | null>(null)
  const [pending, startTransition] = React.useTransition()
  const upload = useRecordingUpload(options)
  const locale = useLocale()
  const t = overview[locale].importCard

  const selectorNames = settings[locale].fields.selectors
  const languages = [
    {
      value: DEFAULT,
      label: t.defaultOption(languageLabel(defaults.language, locale)),
    },
    ...languageOptions(locale),
  ]
  const selectors = [
    {
      value: DEFAULT,
      label: t.defaultOption(selectorNames[defaults.selectorMode].label),
    },
    ...SELECTORS.filter((s) => s.value !== "anthropic" || claudeAvailable).map(
      (s) => ({ value: s.value, label: selectorNames[s.value].label })
    ),
  ]

  const submit = (event: React.FormEvent) => {
    event.preventDefault()
    startTransition(async () => {
      const result = await importFromUrlAction(url, options)
      if (!result.ok) {
        setError(result.error.message)
        return
      }
      setError(null)
      if (extension && isYouTubeUrl(url)) notifyPending(true)
      toast.success(t.started)
      router.push(`/projects/${result.value.projectId}`)
    })
  }

  return (
    <section
      id="import"
      aria-label={t.label}
      className="relative isolate scroll-mt-6 overflow-hidden rounded-[18px] bg-graphite before:pointer-events-none before:absolute before:top-1/2 before:left-1/2 before:-z-10 before:h-[900px] before:w-[1100px] before:-translate-1/2 before:bg-[radial-gradient(closest-side,rgb(120_132_230/0.085),rgb(120_132_230/0.03)_55%,transparent)]"
    >
      <Dropzone
        clickable={false}
        accept={ACCEPT}
        maxSize={maxBytes}
        disabled={upload.progress !== null}
        onFilesAccepted={([file]) => file && void upload.start(file)}
        onFilesRejected={([rejection]) =>
          rejection &&
          toast.error(overview[locale].uploader.rejections[rejection.reason])
        }
        className="min-h-0 gap-[18px] rounded-none border-0 px-6 pt-10 pb-7 data-[dragging=true]:inset-ring-2 data-[dragging=true]:inset-ring-lav/60"
      >
        {upload.progress !== null ? (
          <UploadProgress
            progress={upload.progress}
            fileName={upload.fileName}
            preview={upload.preview}
          />
        ) : (
          <>
            <span
              aria-hidden
              className="grid size-[52px] place-items-center rounded-full bg-glass-2 inset-ring-1 inset-ring-white/10 [&_svg]:size-[22px]"
            >
              <UploadSimpleIcon />
            </span>
            <div className="grid gap-1">
              <h2 className="text-[19px] font-semibold tracking-[-0.025em]">
                {t.title}
              </h2>
              <p className="text-[13px] text-tertiary">
                {t.formats(formatBytes(maxBytes, locale))}
              </p>
            </div>
            <form
              aria-label={t.form}
              onSubmit={submit}
              className="grid w-[min(640px,100%)] gap-2 text-start"
            >
              <div className="flex flex-wrap items-center gap-2">
                <InputGroup className="h-11 min-w-0 flex-[1_1_320px] rounded-full">
                  <InputGroupAddon className="ps-3.5">
                    <LinkIcon aria-hidden />
                  </InputGroupAddon>
                  <InputGroupInput
                    type="url"
                    inputMode="url"
                    aria-label={t.linkLabel}
                    placeholder="https://www.youtube.com/watch?v=…"
                    value={url}
                    aria-invalid={Boolean(error)}
                    onChange={(event) => setUrl(event.target.value)}
                    required
                  />
                </InputGroup>
                <Button type="submit" variant="primary" disabled={pending}>
                  {pending && <Spinner data-icon="inline-start" />}
                  {t.submit}
                </Button>
                <DropzoneTrigger className="inline-flex h-9 items-center rounded-full px-3.5 text-sm font-semibold text-muted-foreground transition-colors hover:bg-glass hover:text-foreground">
                  {t.browse}
                </DropzoneTrigger>
              </div>
              {extension && isYouTubeUrl(url) && (
                <ExtensionPrompt {...extension} />
              )}
              {error && <FieldError>{error}</FieldError>}
            </form>
          </>
        )}
      </Dropzone>
      <div className="flex flex-wrap items-center gap-x-[18px] gap-y-2 bg-white/[0.015] px-[22px] py-3.5 text-[13px] text-tertiary shadow-[inset_0_1px_0_var(--hair)]">
        <span className="mono-label">{t.thisImport}</span>
        <OptionSelect
          id="import-language"
          label={common[locale].language}
          items={languages}
          value={options.language ?? DEFAULT}
          onChange={(value) =>
            setOptions((current) => ({
              ...current,
              language: value === DEFAULT ? undefined : value,
            }))
          }
        />
        <OptionSelect
          id="import-selector"
          label={t.highlights}
          items={selectors}
          value={options.selectorMode ?? DEFAULT}
          onChange={(value) =>
            setOptions((current) => ({
              ...current,
              selectorMode:
                value === DEFAULT ? undefined : (value as SelectorMode),
            }))
          }
        />
        <span className="ms-auto">{t.rights}</span>
      </div>
    </section>
  )
}
