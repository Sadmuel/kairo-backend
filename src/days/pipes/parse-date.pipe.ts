import { PipeTransform, Injectable, BadRequestException } from '@nestjs/common';

/**
 * Parses a YYYY-MM-DD string to a Date object at UTC midnight.
 * This ensures consistent behavior across all environments.
 */
export function parseDate(dateString: string): Date {
  return new Date(dateString + 'T00:00:00.000Z');
}

export function parseCalendarDate(value: string): Date {
  const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
  if (!dateRegex.test(value)) {
    throw new BadRequestException('Invalid date format. Expected YYYY-MM-DD');
  }

  const date = parseDate(value);
  if (isNaN(date.getTime())) {
    throw new BadRequestException('Invalid date');
  }

  // JS Date normalizes some invalid days, such as February 30.
  const [year, month, day] = value.split('-').map(Number);
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() + 1 !== month ||
    date.getUTCDate() !== day
  ) {
    throw new BadRequestException('Invalid date');
  }

  if (year < 1900 || year > 2100) {
    throw new BadRequestException('Year must be between 1900 and 2100');
  }

  return date;
}

@Injectable()
export class ParseDatePipe implements PipeTransform<string, string> {
  transform(value: string): string {
    parseCalendarDate(value);
    return value;
  }
}
