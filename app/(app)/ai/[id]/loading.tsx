import { Skeleton } from "@/components/ui/skeleton"

export default function Loading() {
  return (
    <div className="flex flex-1 flex-col" aria-busy>
      <div className="flex min-h-[60px] items-center gap-3 px-4 py-2 shadow-[inset_0_-1px_0_var(--hair)]">
        <Skeleton className="size-8 rounded-full" />
        <div className="grid flex-1 gap-1.5">
          <Skeleton className="h-3 w-48" />
          <Skeleton className="h-4 w-64" />
        </div>
        <Skeleton className="h-9 w-40 rounded-full" />
        <Skeleton className="h-9 w-36 rounded-full" />
      </div>
      <div className="flex flex-1 flex-col min-[1180px]:flex-row">
        <div className="grid flex-1 content-start gap-3 px-[max(20px,2.5vw)] pt-8 md:grid-cols-3">
          {Array.from({ length: 3 }, (_, i) => (
            <Skeleton key={i} className="h-36 rounded-[14px]" />
          ))}
        </div>
        <div className="grid content-start gap-4 p-[22px] shadow-[inset_0_1px_0_var(--hair)] min-[1180px]:w-[340px] min-[1180px]:shadow-[inset_1px_0_0_var(--hair)]">
          <Skeleton className="h-3 w-32" />
          <Skeleton className="h-5 w-56" />
          <Skeleton className="h-24" />
        </div>
      </div>
    </div>
  )
}
