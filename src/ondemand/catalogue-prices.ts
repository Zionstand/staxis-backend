import type { ServiceCategory, ServiceTask } from 'generated/prisma/client';
import { nairaFromKobo } from 'src/money/naira';

// Catalogue prices are read from the kobo columns. PrismaService omits those by
// default, so every catalogue read has to ask for them with these and then map
// the row, which also keeps the BigInt out of the response.
export const WITH_TASK_KOBO = { fixedPriceMinor: false } as const;
export const WITH_CATEGORY_KOBO = { hourlyRateMinor: false } as const;

export function pricedTask<T extends Pick<ServiceTask, 'fixedPriceMinor'>>({
  fixedPriceMinor,
  ...task
}: T) {
  return { ...task, fixedPrice: nairaFromKobo(fixedPriceMinor) };
}

export function pricedCategory<
  T extends Pick<ServiceCategory, 'hourlyRateMinor'> & {
    tasks: Pick<ServiceTask, 'fixedPriceMinor'>[];
  },
>({ hourlyRateMinor, tasks, ...category }: T) {
  return {
    ...category,
    // hourlyRate is required, so the trigger always fills its kobo twin.
    hourlyRate: nairaFromKobo(hourlyRateMinor!),
    tasks: (tasks as T['tasks']).map((task: T['tasks'][number]) =>
      pricedTask(task),
    ),
  };
}
