import { Injectable, NotFoundException, BadRequestException, Inject, LoggerService } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { WINSTON_MODULE_NEST_PROVIDER } from 'nest-winston';
import { PrismaService, TransactionClient } from 'src/prisma/prisma.service';
import { DaysService } from 'src/days/days.service';
import {
  CreateTimeBlockDto,
  UpdateTimeBlockDto,
  ReorderTimeBlocksDto,
  DuplicateTimeBlockDto,
} from './dto';

@Injectable()
export class TimeBlocksService {
  constructor(
    private prisma: PrismaService,
    private daysService: DaysService,
    @Inject(WINSTON_MODULE_NEST_PROVIDER)
    private readonly logger: LoggerService,
  ) {}

  async findByDay(dayId: string, userId: string) {
    await this.daysService.findOne(dayId, userId);

    return this.prisma.timeBlock.findMany({
      where: { dayId },
      include: {
        notes: { orderBy: { order: 'asc' } },
      },
      orderBy: { order: 'asc' },
    });
  }

  async findOne(id: string, userId: string) {
    const timeBlock = await this.prisma.timeBlock.findFirst({
      where: { id },
      include: {
        day: true,
        notes: { orderBy: { order: 'asc' } },
      },
    });

    if (!timeBlock || timeBlock.day.userId !== userId) {
      throw new NotFoundException('Time block not found');
    }

    return timeBlock;
  }

  async create(userId: string, dto: CreateTimeBlockDto) {
    await this.daysService.findOne(dto.dayId, userId);

    if (dto.startTime >= dto.endTime) {
      throw new BadRequestException('End time must be after start time');
    }

    if (dto.order !== undefined) {
      const order = dto.order;
      const created = await this.prisma.$transaction(
        async (tx) => {
          // Materialization reserves orders under the same day lock.
          await this.lockDay(tx, dto.dayId);
          const existing = await tx.timeBlock.findFirst({
            where: { dayId: dto.dayId, order },
          });
          if (existing) {
            throw new BadRequestException(
              `A time block with order ${order} already exists for this day`,
            );
          }

          return tx.timeBlock.create({
            data: {
              name: dto.name,
              startTime: dto.startTime,
              endTime: dto.endTime,
              color: dto.color,
              order,
              dayId: dto.dayId,
            },
            include: {
              notes: true,
            },
          });
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
      );
      this.logger.log(
        { message: 'Time block created', timeBlockId: created.id, dayId: dto.dayId },
        'TimeBlocksService',
      );
      return created;
    }

    // Atomically get and increment the order counter, then create the time block
    const result = await this.prisma.$transaction(async (tx: TransactionClient) => {
      const day = await tx.day.update({
        where: { id: dto.dayId },
        data: { nextTimeBlockOrder: { increment: 1 } },
        select: { nextTimeBlockOrder: true },
      });
      const order = day.nextTimeBlockOrder - 1;

      return tx.timeBlock.create({
        data: {
          name: dto.name,
          startTime: dto.startTime,
          endTime: dto.endTime,
          color: dto.color,
          order,
          dayId: dto.dayId,
        },
        include: {
          notes: true,
        },
      });
    });
    this.logger.log(
      { message: 'Time block created', timeBlockId: result.id, dayId: dto.dayId },
      'TimeBlocksService',
    );
    return result;
  }

  async update(id: string, userId: string, dto: UpdateTimeBlockDto) {
    const timeBlock = await this.findOne(id, userId);

    const startTime = dto.startTime ?? timeBlock.startTime;
    const endTime = dto.endTime ?? timeBlock.endTime;
    if (startTime >= endTime) {
      throw new BadRequestException('End time must be after start time');
    }

    // If isCompleted is being updated, wrap both operations in a transaction
    if (dto.isCompleted !== undefined) {
      return this.prisma.$transaction(async (tx: TransactionClient) => {
        await this.lockDay(tx, timeBlock.dayId);
        const updated = await tx.timeBlock.update({
          where: { id },
          data: dto,
          include: {
            notes: { orderBy: { order: 'asc' } },
          },
        });

        await this.daysService.updateCompletionStatus(timeBlock.dayId, tx);

        return updated;
      });
    }

    return this.prisma.timeBlock.update({
      where: { id },
      data: dto,
      include: {
        notes: { orderBy: { order: 'asc' } },
      },
    });
  }

  async remove(id: string, userId: string) {
    // Verify ownership first (outside transaction for better error messages)
    const timeBlock = await this.findOne(id, userId);
    const { dayId } = timeBlock;

    await this.prisma.$transaction(async (tx) => {
      if (timeBlock.templateId) {
        // Keep the same template-before-day lock order as materialization.
        await tx.$queryRaw`
          SELECT "id" FROM "TimeBlockTemplate" WHERE "id" = ${timeBlock.templateId} FOR KEY SHARE
        `;
      }
      await this.lockDay(tx, dayId);

      // Re-fetch within transaction for consistency, including day date for exclusion
      const block = await tx.timeBlock.findUnique({
        where: { id },
        include: { day: { select: { date: true } } },
      });

      if (!block) {
        throw new NotFoundException('Time block not found');
      }

      await tx.timeBlock.delete({
        where: { id },
      });

      // If this was a recurring block, create an exclusion to prevent re-materialization
      if (block.templateId) {
        await tx.materializationExclusion.upsert({
          where: {
            templateId_date: {
              templateId: block.templateId,
              date: block.day.date,
            },
          },
          create: { templateId: block.templateId, date: block.day.date },
          update: {},
        });
      }

      // Reorder remaining time blocks sequentially (lowest order first)
      // to avoid unique constraint violation on (dayId, order)
      const blocksToReorder = await tx.timeBlock.findMany({
        where: {
          dayId: block.dayId,
          order: { gt: block.order },
        },
        orderBy: { order: 'asc' },
        select: { id: true, order: true },
      });

      for (const b of blocksToReorder) {
        await tx.timeBlock.update({
          where: { id: b.id },
          data: { order: b.order - 1 },
        });
      }

      // Update completion status within the same transaction for atomicity
      await this.daysService.updateCompletionStatus(dayId, tx);
    });
    this.logger.log(
      { message: 'Time block deleted', timeBlockId: id, dayId },
      'TimeBlocksService',
    );
  }

  private async lockDay(tx: TransactionClient, dayId: string): Promise<void> {
    await tx.$queryRaw`SELECT "id" FROM "Day" WHERE "id" = ${dayId} FOR NO KEY UPDATE`;
  }

  async reorder(userId: string, dayId: string, dto: ReorderTimeBlocksDto) {
    await this.daysService.findOne(dayId, userId);

    // Verify all time block IDs belong to the specified day
    const timeBlocks = await this.prisma.timeBlock.findMany({
      where: { dayId },
      select: { id: true },
    });
    const validIds = new Set(timeBlocks.map((tb) => tb.id));

    for (const id of dto.orderedIds) {
      if (!validIds.has(id)) {
        throw new BadRequestException(`Time block ${id} does not belong to this day`);
      }
    }

    // Two-phase update to avoid unique constraint conflicts:
    // Phase 1: Set all orders to negative temporary values
    const tempUpdates = dto.orderedIds.map((id, index) =>
      this.prisma.timeBlock.update({
        where: { id },
        data: { order: -(index + 1) },
      }),
    );

    // Phase 2: Set all orders to their final positive values
    const finalUpdates = dto.orderedIds.map((id, index) =>
      this.prisma.timeBlock.update({
        where: { id },
        data: { order: index },
      }),
    );

    await this.prisma.$transaction([...tempUpdates, ...finalUpdates]);

    return this.findByDay(dayId, userId);
  }

  async duplicate(id: string, userId: string, dto: DuplicateTimeBlockDto) {
    // Find source time block with relations
    const source = await this.prisma.timeBlock.findFirst({
      where: { id },
      include: {
        day: true,
        notes: { orderBy: { order: 'asc' } },
        todos: { orderBy: { order: 'asc' } },
      },
    });

    if (!source || source.day.userId !== userId) {
      throw new NotFoundException('Time block not found');
    }

    // Validate target day ownership
    const targetDay = await this.prisma.day.findFirst({
      where: { id: dto.targetDayId, userId },
    });

    if (!targetDay) {
      throw new NotFoundException('Target day not found');
    }

    // Determine times (use overrides or source times)
    const startTime = dto.startTime ?? source.startTime;
    const endTime = dto.endTime ?? source.endTime;

    // Validate time range
    if (startTime >= endTime) {
      throw new BadRequestException('End time must be after start time');
    }

    // Create duplicate in transaction
    return this.prisma.$transaction(async (tx: TransactionClient) => {
      // Get next order for target day
      const day = await tx.day.update({
        where: { id: dto.targetDayId },
        data: { nextTimeBlockOrder: { increment: 1 } },
        select: { nextTimeBlockOrder: true },
      });
      const order = day.nextTimeBlockOrder - 1;

      // Create the time block
      const newTimeBlock = await tx.timeBlock.create({
        data: {
          name: source.name,
          startTime,
          endTime,
          color: source.color,
          isCompleted: false, // Always start uncompleted
          order,
          dayId: dto.targetDayId,
        },
      });

      // Optionally duplicate notes (default: true)
      if (dto.includeNotes !== false && source.notes.length > 0) {
        await tx.note.createMany({
          data: source.notes.map((note, index) => ({
            content: note.content,
            order: index,
            timeBlockId: newTimeBlock.id,
          })),
        });
      }

      // Optionally duplicate todos (default: false)
      if (dto.includeTodos && source.todos.length > 0) {
        await tx.todo.createMany({
          data: source.todos.map((todo, index) => ({
            title: todo.title,
            isCompleted: false, // Always start uncompleted
            deadline: null, // Clear deadline for duplicated todos
            order: index,
            userId,
            timeBlockId: newTimeBlock.id,
          })),
        });
      }

      this.logger.log(
        { message: 'Time block duplicated', sourceId: id, newId: newTimeBlock.id, targetDayId: dto.targetDayId },
        'TimeBlocksService',
      );

      // Return with relations
      return tx.timeBlock.findUnique({
        where: { id: newTimeBlock.id },
        include: {
          notes: { orderBy: { order: 'asc' } },
          todos: { orderBy: { order: 'asc' } },
        },
      });
    });
  }
}
