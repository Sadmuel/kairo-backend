import { Injectable, NotFoundException, BadRequestException, Inject, LoggerService } from '@nestjs/common';
import { Prisma, TimeBlockTemplate } from '@prisma/client';
import { WINSTON_MODULE_NEST_PROVIDER } from 'nest-winston';
import { parseCalendarDate } from 'src/days/pipes';
import { PrismaService, TransactionClient } from 'src/prisma/prisma.service';
import {
  CreateTimeBlockTemplateDto,
  UpdateTimeBlockTemplateDto,
  DeactivateTemplateDto,
} from './dto';

type TemplateSchedule = Pick<TimeBlockTemplate, 'id' | 'daysOfWeek' | 'activeFrom' | 'activeUntil'>;

@Injectable()
export class TimeBlockTemplatesService {
  constructor(
    private prisma: PrismaService,
    @Inject(WINSTON_MODULE_NEST_PROVIDER)
    private readonly logger: LoggerService,
  ) {}

  async findAll(userId: string) {
    return this.prisma.timeBlockTemplate.findMany({
      where: { userId },
      include: {
        notes: { orderBy: { order: 'asc' } },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async findOne(id: string, userId: string) {
    const template = await this.prisma.timeBlockTemplate.findFirst({
      where: { id, userId },
      include: {
        notes: { orderBy: { order: 'asc' } },
      },
    });

    if (!template) {
      throw new NotFoundException('Time block template not found');
    }

    return template;
  }

  async create(userId: string, dto: CreateTimeBlockTemplateDto) {
    if (dto.startTime >= dto.endTime) {
      throw new BadRequestException('End time must be after start time');
    }

    // Ensure daysOfWeek has unique values
    const uniqueDays = [...new Set(dto.daysOfWeek)];
    if (uniqueDays.length !== dto.daysOfWeek.length) {
      throw new BadRequestException('daysOfWeek must contain unique values');
    }

    if (dto.todoTitles?.length && dto.activeFrom === undefined) {
      throw new BadRequestException('activeFrom is required for recurring tasks');
    }
    const activeFrom = dto.activeFrom === undefined ? undefined : parseCalendarDate(dto.activeFrom);

    const template = await this.prisma.timeBlockTemplate.create({
      data: {
        name: dto.name,
        startTime: dto.startTime,
        endTime: dto.endTime,
        color: dto.color,
        daysOfWeek: dto.daysOfWeek,
        activeFrom,
        todoTitles: dto.todoTitles,
        userId,
        notes: dto.notes?.length
          ? {
              create: dto.notes.map((note) => ({
                content: note.content,
                order: note.order,
              })),
            }
          : undefined,
      },
      include: {
        notes: { orderBy: { order: 'asc' } },
      },
    });

    this.logger.log(
      { message: 'Template created', templateId: template.id },
      'TimeBlockTemplatesService',
    );

    return template;
  }

  async update(id: string, userId: string, dto: UpdateTimeBlockTemplateDto) {
    const template = await this.findOne(id, userId);

    const startTime = dto.startTime ?? template.startTime;
    const endTime = dto.endTime ?? template.endTime;
    if (startTime >= endTime) {
      throw new BadRequestException('End time must be after start time');
    }

    if (dto.daysOfWeek) {
      const uniqueDays = [...new Set(dto.daysOfWeek)];
      if (uniqueDays.length !== dto.daysOfWeek.length) {
        throw new BadRequestException('daysOfWeek must contain unique values');
      }
    }

    return this.prisma.timeBlockTemplate.update({
      where: { id },
      data: {
        name: dto.name,
        startTime: dto.startTime,
        endTime: dto.endTime,
        color: dto.color,
        daysOfWeek: dto.daysOfWeek,
        ...(dto.todoTitles !== undefined && { todoTitles: { set: dto.todoTitles } }),
      },
      include: {
        notes: { orderBy: { order: 'asc' } },
      },
    });
  }

  async remove(id: string, userId: string) {
    await this.findOne(id, userId);

    await this.prisma.timeBlockTemplate.delete({
      where: { id },
    });

    this.logger.log(
      { message: 'Template deleted', templateId: id },
      'TimeBlockTemplatesService',
    );
  }

  async deactivate(id: string, userId: string, dto: DeactivateTemplateDto) {
    await this.findOne(id, userId);

    const activeUntil = dto.activeUntil ? new Date(dto.activeUntil) : new Date();

    return this.prisma.$transaction(async (tx: TransactionClient) => {
      await tx.timeBlockTemplate.update({
        where: { id },
        data: { isActive: false, activeUntil },
      });

      if (dto.deleteFutureOccurrences) {
        const today = new Date();
        today.setUTCHours(0, 0, 0, 0);

        // Delete future uncompleted materialized blocks
        await tx.timeBlock.deleteMany({
          where: {
            templateId: id,
            isCompleted: false,
            day: { date: { gte: today } },
          },
        });
      }

      return tx.timeBlockTemplate.findUnique({
        where: { id },
        include: { notes: { orderBy: { order: 'asc' } } },
      });
    });
  }

  // ─── Materialization Engine ──────────────────────────────────────────

  async materializeForDateRange(userId: string, startDate: Date, endDate: Date): Promise<void> {
    const schedules = await this.prisma.timeBlockTemplate.findMany({
      where: {
        userId,
        isActive: true,
        AND: [
          { OR: [{ activeFrom: null }, { activeFrom: { lte: endDate } }] },
          { OR: [{ activeUntil: null }, { activeUntil: { gte: startDate } }] },
        ],
      },
      select: { id: true, daysOfWeek: true, activeFrom: true, activeUntil: true },
    });
    if (schedules.length === 0) return;

    const templateIds = schedules.map((schedule) => schedule.id);
    const dateRange = { gte: startDate, lte: endDate };
    const [existingBlocks, exclusions] = await Promise.all([
      this.prisma.timeBlock.findMany({
        where: { templateId: { in: templateIds }, day: { userId, date: dateRange } },
        select: { templateId: true, day: { select: { date: true } } },
      }),
      this.prisma.materializationExclusion.findMany({
        where: { templateId: { in: templateIds }, date: dateRange },
        select: { templateId: true, date: true },
      }),
    ]);

    const skippedOccurrences = new Set([
      ...existingBlocks.map((block) => `${block.templateId}:${block.day.date.getTime()}`),
      ...exclusions.map((exclusion) => `${exclusion.templateId}:${exclusion.date.getTime()}`),
    ]);
    if (this.collectCandidateDays(schedules, startDate, endDate, skippedOccurrences).length === 0) {
      return;
    }

    await this.prisma.$transaction(
      async (tx) => {
        // Serialize against edits and deactivation before acquiring day locks.
        const lockedTemplates = await tx.$queryRaw<{ id: string }[]>`
          SELECT "id" FROM "TimeBlockTemplate"
          WHERE "userId" = ${userId} AND "isActive" AND "id" IN (${Prisma.join(templateIds)})
          ORDER BY "id" FOR SHARE
        `;
        if (lockedTemplates.length === 0) return;

        const activeTemplateIds = lockedTemplates.map((template) => template.id);
        const templates = await tx.timeBlockTemplate.findMany({
          where: { id: { in: activeTemplateIds } },
          include: { notes: { orderBy: { order: 'asc' } } },
        });
        const candidates = this.collectCandidateDays(
          templates,
          startDate,
          endDate,
          skippedOccurrences,
        );
        if (candidates.length === 0) return;

        await tx.day.createMany({
          data: candidates.map(({ date }) => ({ userId, date })),
          skipDuplicates: true,
        });

        const dates = candidates.map(
          ({ date }) => Prisma.sql`${date.toISOString().slice(0, 10)}::date`,
        );
        const lockedDays = await tx.$queryRaw<
          { id: string; date: Date; nextTimeBlockOrder: number }[]
        >`
          SELECT "id", "date", "nextTimeBlockOrder" FROM "Day"
          WHERE "userId" = ${userId} AND "date" IN (${Prisma.join(dates)})
          ORDER BY "date" FOR NO KEY UPDATE
        `;
        const daysByDate = new Map(lockedDays.map((day) => [day.date.getTime(), day]));
        // Re-read occurrences and exclusions after the locks, including concurrent commits.
        const blocks = await tx.timeBlock.findMany({
          where: { dayId: { in: lockedDays.map((day) => day.id) } },
          select: { dayId: true, templateId: true, order: true },
        });
        const latestExclusions = await tx.materializationExclusion.findMany({
          where: { templateId: { in: activeTemplateIds }, date: dateRange },
          select: { templateId: true, date: true },
        });
        const existing = new Set(blocks.map((block) => `${block.templateId}:${block.dayId}`));
        const excluded = new Set(
          latestExclusions.map(
            (exclusion) => `${exclusion.templateId}:${exclusion.date.getTime()}`,
          ),
        );
        const highestOrders = new Map<string, number>();
        for (const block of blocks) {
          highestOrders.set(
            block.dayId,
            Math.max(highestOrders.get(block.dayId) ?? -1, block.order),
          );
        }

        for (const candidate of candidates) {
          const dayKey = candidate.date.getTime();
          const day = daysByDate.get(dayKey);
          if (!day) continue;

          const missing = candidate.templates.filter(
            (template) =>
              !existing.has(`${template.id}:${day.id}`) &&
              !excluded.has(`${template.id}:${dayKey}`),
          );
          if (missing.length === 0) continue;

          // Explicitly ordered existing blocks may have advanced beyond the day counter.
          const firstOrder = Math.max(
            day.nextTimeBlockOrder,
            (highestOrders.get(day.id) ?? -1) + 1,
          );
          await tx.day.update({
            where: { id: day.id },
            data: { nextTimeBlockOrder: firstOrder + missing.length },
          });

          for (const [index, template] of missing.entries()) {
            const newBlock = await tx.timeBlock.create({
              data: {
                name: template.name,
                startTime: template.startTime,
                endTime: template.endTime,
                color: template.color,
                order: firstOrder + index,
                dayId: day.id,
                templateId: template.id,
                nextNoteOrder: template.notes.length,
              },
            });

            if (template.notes.length > 0) {
              await tx.note.createMany({
                data: template.notes.map((note, order) => ({
                  content: note.content,
                  order,
                  timeBlockId: newBlock.id,
                })),
              });
            }

            if (template.todoTitles.length > 0) {
              await tx.todo.createMany({
                data: template.todoTitles.map((title, order) => ({
                  title,
                  order,
                  userId,
                  timeBlockId: newBlock.id,
                })),
              });
            }
          }
        }
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
    );
  }

  private collectCandidateDays<T extends TemplateSchedule>(
    templates: T[],
    startDate: Date,
    endDate: Date,
    skippedOccurrences: ReadonlySet<string>,
  ) {
    const candidates: { date: Date; templates: T[] }[] = [];
    for (
      const date = new Date(startDate);
      date <= endDate;
      date.setUTCDate(date.getUTCDate() + 1)
    ) {
      const weekday = date.getUTCDay() || 7;
      const scheduled = templates.filter(
        (template) =>
          template.daysOfWeek.includes(weekday) &&
          (!template.activeFrom || template.activeFrom <= date) &&
          (!template.activeUntil || template.activeUntil >= date) &&
          !skippedOccurrences.has(`${template.id}:${date.getTime()}`),
      );
      if (scheduled.length > 0) {
        candidates.push({ date: new Date(date), templates: scheduled });
      }
    }
    return candidates;
  }

  async materializeForDate(userId: string, date: Date): Promise<void> {
    return this.materializeForDateRange(userId, date, date);
  }
}
