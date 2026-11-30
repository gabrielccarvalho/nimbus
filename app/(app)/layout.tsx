import { cookies } from "next/headers"

import { AppSidebar } from "@/components/app-shell/app-sidebar"
import { CommandPaletteProvider } from "@/components/app-shell/command-palette"
import { shell } from "@/components/app-shell/messages"
import { PageShortcutsProvider } from "@/components/app-shell/page-shortcuts"
import { SIDEBAR_COOKIE } from "@/components/app-shell/sidebar-cookie"
import { NimbusExtensionBridge } from "@/components/projects/nimbus-extension-bridge"
import { getMessages } from "@/lib/i18n/server"
import { initials } from "@/features/accounts/schema"
import { requireViewer } from "@/features/accounts/session"
import {
  countProjects,
  hasDownloadingYouTubeImport,
  listRecentProjects,
} from "@/features/projects/queries"
import { relaysYouTube } from "@/features/relay/enabled"

export default async function AppLayout({
  children,
}: {
  children: React.ReactNode
}) {
  const { user, workspace } = await requireViewer()
  const cookieStore = await cookies()
  const collapsed = cookieStore.get(SIDEBAR_COOKIE)?.value === "false"
  const relays = relaysYouTube()
  const [recent, projectCount, t, importing] = await Promise.all([
    listRecentProjects(3),
    countProjects(),
    getMessages(shell),
    relays && hasDownloadingYouTubeImport(),
  ])

  return (
    <CommandPaletteProvider>
      <PageShortcutsProvider>
        {relays && <NimbusExtensionBridge pending={importing} />}
        <a
          href="#main"
          className="sr-only z-50 rounded-full bg-graphite-3 px-4 py-2 text-sm font-semibold focus:not-sr-only focus:fixed focus:start-4 focus:top-4"
        >
          {t.skipToContent}
        </a>
        <div className="flex min-h-svh flex-col md:flex-row">
          <AppSidebar
            recent={recent}
            projectCount={projectCount}
            defaultCollapsed={collapsed}
            account={{
              name: user.name,
              email: user.email,
              initials: initials(user.name),
              image: user.image ?? null,
            }}
            workspace={{
              name: workspace.name,
              initials: initials(workspace.name),
              image: workspace.image,
              planName: t.plans[workspace.plan],
            }}
          />
          <div className="flex min-w-0 flex-1 flex-col">
            <main
              id="main"
              tabIndex={-1}
              className="flex flex-1 flex-col outline-none"
            >
              {children}
            </main>
          </div>
        </div>
      </PageShortcutsProvider>
    </CommandPaletteProvider>
  )
}
