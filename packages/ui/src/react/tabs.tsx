import { Tabs as TabsPrimitive } from '@base-ui/react/tabs';

import { cn } from '../recipes.ts';

type WithoutClassName<T> = Omit<T, 'className'> & { className?: string };

export type TabsProps = WithoutClassName<TabsPrimitive.Root.Props>;
export type TabsListProps = WithoutClassName<TabsPrimitive.List.Props>;
export type TabsTriggerProps = WithoutClassName<TabsPrimitive.Tab.Props>;
export type TabsContentProps = WithoutClassName<TabsPrimitive.Panel.Props>;

/** The tab set, which keeps its selected/value state in Base UI. */
export function Tabs({ className, ...props }: TabsProps) {
  return (
    <TabsPrimitive.Root
      data-slot="tabs"
      className={cn('flex flex-col gap-3', className)}
      {...props}
    />
  );
}

export function TabsList({ className, ...props }: TabsListProps) {
  return (
    <TabsPrimitive.List
      data-slot="tabs-list"
      className={cn(
        'inline-flex h-9 w-fit items-center justify-center rounded-lg bg-muted p-1 text-muted-foreground',
        className,
      )}
      {...props}
    />
  );
}

/**
 * A tab reads as a quiet word until it is current. Base UI sets `data-active`,
 * so the surface change needs no JavaScript of ours.
 */
export function TabsTrigger({ className, ...props }: TabsTriggerProps) {
  return (
    <TabsPrimitive.Tab
      data-slot="tabs-trigger"
      className={cn(
        "inline-flex h-[calc(100%-1px)] flex-1 items-center justify-center gap-1.5 rounded-md border border-transparent px-2.5 py-1 text-sm font-medium whitespace-nowrap text-muted-foreground transition-[color,background-color,box-shadow] duration-150 outline-none hover:text-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/55 disabled:pointer-events-none disabled:opacity-50 data-active:bg-background data-active:text-foreground data-active:shadow-sm motion-reduce:transition-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      {...props}
    />
  );
}

export function TabsContent({ className, ...props }: TabsContentProps) {
  return (
    <TabsPrimitive.Panel
      data-slot="tabs-content"
      className={cn('flex-1 outline-none', className)}
      {...props}
    />
  );
}
