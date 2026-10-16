import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

/** Standard class merger (shadcn convention): conditional classes, duplicates resolved. */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
