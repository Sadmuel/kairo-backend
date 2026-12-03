import { Test, TestingModule } from '@nestjs/testing';
import { NotFoundException, BadRequestException } from '@nestjs/common';
import { mockLoggerProvider } from '../common/test/mock-logger';
import { TimeBlockTemplatesService } from './time-block-templates.service';
import { PrismaService } from '../prisma/prisma.service';

describe('TimeBlockTemplatesService', () => {
  let service: TimeBlockTemplatesService;
  let prisma: jest.Mocked<PrismaService>;

  const mockTemplate = {
    id: 'tpl-123',
    name: 'Gym',
    startTime: '07:00',
    endTime: '08:00',
    color: '#A5D8FF',
    daysOfWeek: [1, 3, 5],
    todoTitles: [],
    isActive: true,
    activeFrom: null,
    activeUntil: null,
    userId: 'user-123',
    createdAt: new Date(),
    updatedAt: new Date(),
    notes: [],
  };

  const mockPrismaService = {
    timeBlockTemplate: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
    timeBlock: {
      findMany: jest.fn(),
    },
    materializationExclusion: {
      findMany: jest.fn(),
    },
    $transaction: jest.fn(),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TimeBlockTemplatesService,
        {
          provide: PrismaService,
          useValue: mockPrismaService,
        },
        mockLoggerProvider,
      ],
    }).compile();

    service = module.get<TimeBlockTemplatesService>(TimeBlockTemplatesService);
    prisma = module.get(PrismaService);

    jest.clearAllMocks();
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  // ─── findAll ──────────────────────────────────────────────────────────

  describe('findAll', () => {
    it('should return all templates for a user', async () => {
      const templates = [mockTemplate];
      mockPrismaService.timeBlockTemplate.findMany.mockResolvedValue(templates);

      const result = await service.findAll('user-123');

      expect(result).toEqual(templates);
      expect(prisma.timeBlockTemplate.findMany).toHaveBeenCalledWith({
        where: { userId: 'user-123' },
        include: { notes: { orderBy: { order: 'asc' } } },
        orderBy: { createdAt: 'desc' },
      });
    });

    it('should return empty array when user has no templates', async () => {
      mockPrismaService.timeBlockTemplate.findMany.mockResolvedValue([]);

      const result = await service.findAll('user-123');

      expect(result).toEqual([]);
    });
  });

  // ─── findOne ──────────────────────────────────────────────────────────

  describe('findOne', () => {
    it('should return template when found', async () => {
      mockPrismaService.timeBlockTemplate.findFirst.mockResolvedValue(mockTemplate);

      const result = await service.findOne('tpl-123', 'user-123');

      expect(result).toEqual(mockTemplate);
      expect(prisma.timeBlockTemplate.findFirst).toHaveBeenCalledWith({
        where: { id: 'tpl-123', userId: 'user-123' },
        include: { notes: { orderBy: { order: 'asc' } } },
      });
    });

    it('should throw NotFoundException when template not found', async () => {
      mockPrismaService.timeBlockTemplate.findFirst.mockResolvedValue(null);

      await expect(service.findOne('nonexistent', 'user-123')).rejects.toThrow(NotFoundException);
      await expect(service.findOne('nonexistent', 'user-123')).rejects.toThrow(
        'Time block template not found',
      );
    });

    it('should throw NotFoundException when template belongs to different user', async () => {
      mockPrismaService.timeBlockTemplate.findFirst.mockResolvedValue(null);

      await expect(service.findOne('tpl-123', 'other-user')).rejects.toThrow(NotFoundException);
    });
  });

  // ─── create ───────────────────────────────────────────────────────────

  describe('create', () => {
    const createDto = {
      name: 'Gym',
      startTime: '07:00',
      endTime: '08:00',
      color: '#A5D8FF',
      daysOfWeek: [1, 3, 5],
    };

    it('should create a template without notes', async () => {
      mockPrismaService.timeBlockTemplate.create.mockResolvedValue(mockTemplate);

      const result = await service.create('user-123', createDto);

      expect(result).toEqual(mockTemplate);
      expect(prisma.timeBlockTemplate.create).toHaveBeenCalledWith({
        data: {
          name: 'Gym',
          startTime: '07:00',
          endTime: '08:00',
          color: '#A5D8FF',
          daysOfWeek: [1, 3, 5],
          activeFrom: undefined,
          todoTitles: undefined,
          userId: 'user-123',
          notes: undefined,
        },
        include: { notes: { orderBy: { order: 'asc' } } },
      });
    });

    it('should create a template with nested notes', async () => {
      const dtoWithNotes = {
        ...createDto,
        notes: [
          { content: 'Warm up', order: 0 },
          { content: 'Cool down', order: 1 },
        ],
      };
      mockPrismaService.timeBlockTemplate.create.mockResolvedValue({
        ...mockTemplate,
        notes: dtoWithNotes.notes,
      });

      await service.create('user-123', dtoWithNotes);

      expect(prisma.timeBlockTemplate.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          notes: {
            create: [
              { content: 'Warm up', order: 0 },
              { content: 'Cool down', order: 1 },
            ],
          },
        }),
        include: { notes: { orderBy: { order: 'asc' } } },
      });
    });

    it('should store ordered titles and the civil date when creating a checklist', async () => {
      mockPrismaService.timeBlockTemplate.create.mockResolvedValue(mockTemplate);

      await service.create('user-123', {
        ...createDto,
        activeFrom: '2024-01-15',
        todoTitles: ['Warm up', 'Cool down'],
      });

      expect(prisma.timeBlockTemplate.create).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({
          activeFrom: new Date('2024-01-15T00:00:00.000Z'),
          todoTitles: ['Warm up', 'Cool down'],
        }),
      }));
    });

    it('should throw BadRequestException when end time is before start time', async () => {
      await expect(
        service.create('user-123', { ...createDto, startTime: '10:00', endTime: '08:00' }),
      ).rejects.toThrow(BadRequestException);
      await expect(
        service.create('user-123', { ...createDto, startTime: '10:00', endTime: '08:00' }),
      ).rejects.toThrow('End time must be after start time');
    });

    it('should throw BadRequestException when start and end time are equal', async () => {
      await expect(
        service.create('user-123', { ...createDto, startTime: '08:00', endTime: '08:00' }),
      ).rejects.toThrow(BadRequestException);
    });

    it('should throw BadRequestException when daysOfWeek has duplicates', async () => {
      await expect(
        service.create('user-123', { ...createDto, daysOfWeek: [1, 3, 1] }),
      ).rejects.toThrow(BadRequestException);
      await expect(
        service.create('user-123', { ...createDto, daysOfWeek: [1, 3, 1] }),
      ).rejects.toThrow('daysOfWeek must contain unique values');
    });

    it('should not create notes when notes array is empty', async () => {
      mockPrismaService.timeBlockTemplate.create.mockResolvedValue(mockTemplate);

      await service.create('user-123', { ...createDto, notes: [] });

      expect(prisma.timeBlockTemplate.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ notes: undefined }),
        include: { notes: { orderBy: { order: 'asc' } } },
      });
    });
  });

  // ─── update ───────────────────────────────────────────────────────────

  describe('update', () => {
    it('should update template fields', async () => {
      mockPrismaService.timeBlockTemplate.findFirst.mockResolvedValue(mockTemplate);
      mockPrismaService.timeBlockTemplate.update.mockResolvedValue({
        ...mockTemplate,
        name: 'Yoga',
      });

      const result = await service.update('tpl-123', 'user-123', { name: 'Yoga' });

      expect(result.name).toBe('Yoga');
      expect(prisma.timeBlockTemplate.update).toHaveBeenCalledWith({
        where: { id: 'tpl-123' },
        data: {
          name: 'Yoga',
          startTime: undefined,
          endTime: undefined,
          color: undefined,
          daysOfWeek: undefined,
        },
        include: { notes: { orderBy: { order: 'asc' } } },
      });
    });

    it('should validate time range when updating start time only', async () => {
      mockPrismaService.timeBlockTemplate.findFirst.mockResolvedValue(mockTemplate);

      // Template has endTime 08:00, updating startTime to 09:00 should fail
      await expect(service.update('tpl-123', 'user-123', { startTime: '09:00' })).rejects.toThrow(
        BadRequestException,
      );
    });

    it('should validate time range when updating end time only', async () => {
      mockPrismaService.timeBlockTemplate.findFirst.mockResolvedValue(mockTemplate);

      // Template has startTime 07:00, updating endTime to 06:00 should fail
      await expect(service.update('tpl-123', 'user-123', { endTime: '06:00' })).rejects.toThrow(
        BadRequestException,
      );
    });

    it('should validate daysOfWeek uniqueness on update', async () => {
      mockPrismaService.timeBlockTemplate.findFirst.mockResolvedValue(mockTemplate);

      await expect(
        service.update('tpl-123', 'user-123', { daysOfWeek: [2, 4, 2] }),
      ).rejects.toThrow(BadRequestException);
      await expect(
        service.update('tpl-123', 'user-123', { daysOfWeek: [2, 4, 2] }),
      ).rejects.toThrow('daysOfWeek must contain unique values');
    });

    it('should skip daysOfWeek validation when not provided', async () => {
      mockPrismaService.timeBlockTemplate.findFirst.mockResolvedValue(mockTemplate);
      mockPrismaService.timeBlockTemplate.update.mockResolvedValue(mockTemplate);

      await service.update('tpl-123', 'user-123', { name: 'Updated' });

      // Should not throw
      expect(prisma.timeBlockTemplate.update).toHaveBeenCalled();
    });

    it.each([{ todoTitles: ['Warm up', 'Cool down'] }, { todoTitles: [] }])('should replace the checklist with $todoTitles', async ({ todoTitles }) => {
      mockPrismaService.timeBlockTemplate.findFirst.mockResolvedValue(mockTemplate);
      mockPrismaService.timeBlockTemplate.update.mockResolvedValue(mockTemplate);

      await service.update('tpl-123', 'user-123', { todoTitles });

      expect(prisma.timeBlockTemplate.update).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ todoTitles: { set: todoTitles } }),
      }));
    });

    it('should throw NotFoundException when template not found', async () => {
      mockPrismaService.timeBlockTemplate.findFirst.mockResolvedValue(null);

      await expect(service.update('nonexistent', 'user-123', { name: 'Updated' })).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  // ─── remove ───────────────────────────────────────────────────────────

  describe('remove', () => {
    it('should delete template after ownership check', async () => {
      mockPrismaService.timeBlockTemplate.findFirst.mockResolvedValue(mockTemplate);
      mockPrismaService.timeBlockTemplate.delete.mockResolvedValue(mockTemplate);

      await service.remove('tpl-123', 'user-123');

      expect(prisma.timeBlockTemplate.delete).toHaveBeenCalledWith({
        where: { id: 'tpl-123' },
      });
    });

    it('should throw NotFoundException when template not found', async () => {
      mockPrismaService.timeBlockTemplate.findFirst.mockResolvedValue(null);

      await expect(service.remove('nonexistent', 'user-123')).rejects.toThrow(NotFoundException);
    });
  });

  // ─── deactivate ───────────────────────────────────────────────────────

  describe('deactivate', () => {
    const mockTxClient = {
      timeBlockTemplate: {
        update: jest.fn(),
        findUnique: jest.fn(),
      },
      timeBlock: {
        deleteMany: jest.fn(),
      },
    };

    beforeEach(() => {
      mockTxClient.timeBlockTemplate.update.mockReset();
      mockTxClient.timeBlockTemplate.findUnique.mockReset();
      mockTxClient.timeBlock.deleteMany.mockReset();
      mockPrismaService.$transaction.mockImplementation(async (callback) => callback(mockTxClient));
    });

    it('should deactivate template with provided activeUntil date', async () => {
      mockPrismaService.timeBlockTemplate.findFirst.mockResolvedValue(mockTemplate);
      const deactivatedTemplate = {
        ...mockTemplate,
        isActive: false,
        activeUntil: new Date('2024-02-01'),
      };
      mockTxClient.timeBlockTemplate.findUnique.mockResolvedValue(deactivatedTemplate);

      const result = await service.deactivate('tpl-123', 'user-123', {
        activeUntil: '2024-02-01',
      });

      expect(mockTxClient.timeBlockTemplate.update).toHaveBeenCalledWith({
        where: { id: 'tpl-123' },
        data: { isActive: false, activeUntil: new Date('2024-02-01') },
      });
      expect(result).toEqual(deactivatedTemplate);
    });

    it('should default activeUntil to now when not provided', async () => {
      mockPrismaService.timeBlockTemplate.findFirst.mockResolvedValue(mockTemplate);
      mockTxClient.timeBlockTemplate.findUnique.mockResolvedValue(mockTemplate);

      await service.deactivate('tpl-123', 'user-123', {});

      expect(mockTxClient.timeBlockTemplate.update).toHaveBeenCalledWith({
        where: { id: 'tpl-123' },
        data: { isActive: false, activeUntil: expect.any(Date) },
      });
    });

    it('should delete future uncompleted blocks when deleteFutureOccurrences is true', async () => {
      mockPrismaService.timeBlockTemplate.findFirst.mockResolvedValue(mockTemplate);
      mockTxClient.timeBlock.deleteMany.mockResolvedValue({ count: 3 });
      mockTxClient.timeBlockTemplate.findUnique.mockResolvedValue(mockTemplate);

      await service.deactivate('tpl-123', 'user-123', {
        deleteFutureOccurrences: true,
      });

      expect(mockTxClient.timeBlock.deleteMany).toHaveBeenCalledWith({
        where: {
          templateId: 'tpl-123',
          isCompleted: false,
          day: { date: { gte: expect.any(Date) } },
        },
      });
    });

    it('should not delete future blocks when deleteFutureOccurrences is not set', async () => {
      mockPrismaService.timeBlockTemplate.findFirst.mockResolvedValue(mockTemplate);
      mockTxClient.timeBlockTemplate.findUnique.mockResolvedValue(mockTemplate);

      await service.deactivate('tpl-123', 'user-123', {});

      expect(mockTxClient.timeBlock.deleteMany).not.toHaveBeenCalled();
    });

    it('should return the updated template from within the transaction', async () => {
      mockPrismaService.timeBlockTemplate.findFirst.mockResolvedValue(mockTemplate);
      const deactivated = { ...mockTemplate, isActive: false };
      mockTxClient.timeBlockTemplate.findUnique.mockResolvedValue(deactivated);

      const result = await service.deactivate('tpl-123', 'user-123', {});

      expect(mockTxClient.timeBlockTemplate.findUnique).toHaveBeenCalledWith({
        where: { id: 'tpl-123' },
        include: { notes: { orderBy: { order: 'asc' } } },
      });
      expect(result).toEqual(deactivated);
    });

    it('should throw NotFoundException when template not found', async () => {
      mockPrismaService.timeBlockTemplate.findFirst.mockResolvedValue(null);

      await expect(service.deactivate('nonexistent', 'user-123', {})).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('materializeForDateRange', () => {
    const utcDate = (date: string) => new Date(`${date}T00:00:00.000Z`);
    const monday = '2024-01-15';
    const sunday = '2024-01-21';

    function arrange(templates: object[] = [mockTemplate]) {
      mockPrismaService.timeBlockTemplate.findMany.mockResolvedValue(templates);
      mockPrismaService.timeBlock.findMany.mockResolvedValue([]);
      mockPrismaService.materializationExclusion.findMany.mockResolvedValue([]);

      const createDays = jest.fn();
      const transaction = {
        $queryRaw: jest
          .fn()
          .mockResolvedValueOnce(templates)
          .mockImplementationOnce(async () => {
            const [{ data }] = createDays.mock.calls[0];
            return data.map(({ date }: { date: Date }) => ({
              id: `day-${date.toISOString().slice(0, 10)}`,
              date,
              nextTimeBlockOrder: 2,
            }));
          }),
        timeBlockTemplate: { findMany: jest.fn().mockResolvedValue(templates) },
        day: { createMany: createDays, update: jest.fn() },
        timeBlock: {
          findMany: jest.fn().mockResolvedValue([]),
          create: jest.fn().mockResolvedValue({ id: 'new-block' }),
        },
        materializationExclusion: { findMany: jest.fn().mockResolvedValue([]) },
        note: { createMany: jest.fn() },
        todo: { createMany: jest.fn() },
      };
      mockPrismaService.$transaction.mockImplementation(async (callback) => callback(transaction));
      return transaction;
    }

    it('should do nothing if the user has no active templates', async () => {
      arrange([]);

      await service.materializeForDateRange('user-123', utcDate(monday), utcDate(sunday));

      expect(prisma.timeBlock.findMany).not.toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it.each([
      { daysOfWeek: [1, 3, 5], expected: [monday, '2024-01-17', '2024-01-19'] },
      { daysOfWeek: [2, 4], expected: ['2024-01-16', '2024-01-18'] },
      { daysOfWeek: [7], expected: [sunday] },
    ])('should materialize only days matching $daysOfWeek', async ({ daysOfWeek, expected }) => {
      const tx = arrange([{ ...mockTemplate, daysOfWeek }]);

      await service.materializeForDateRange('user-123', utcDate(monday), utcDate(sunday));

      expect(tx.day.createMany).toHaveBeenCalledWith({
        data: expected.map((date) => ({ userId: 'user-123', date: utcDate(date) })),
        skipDuplicates: true,
      });
      expect(tx.timeBlock.create).toHaveBeenCalledTimes(expected.length);
    });

    it('should respect the inclusive start and end dates', async () => {
      const from = utcDate('2024-01-17');
      const until = utcDate('2024-01-19');
      const tx = arrange([{ ...mockTemplate, activeFrom: from, activeUntil: until }]);

      await service.materializeForDateRange('user-123', utcDate(monday), utcDate(sunday));

      expect(tx.day.createMany).toHaveBeenCalledWith({
        data: [
          { userId: 'user-123', date: from },
          { userId: 'user-123', date: until },
        ],
        skipDuplicates: true,
      });
    });

    it('should skip existing and excluded occurrences before taking locks', async () => {
      const tx = arrange();
      mockPrismaService.timeBlock.findMany.mockResolvedValue([
        { templateId: 'tpl-123', day: { date: utcDate('2024-01-17') } },
      ]);
      mockPrismaService.materializationExclusion.findMany.mockResolvedValue([
        { templateId: 'tpl-123', date: utcDate('2024-01-19') },
      ]);

      await service.materializeForDateRange('user-123', utcDate(monday), utcDate(sunday));

      expect(tx.day.createMany).toHaveBeenCalledWith({
        data: [{ userId: 'user-123', date: utcDate(monday) }],
        skipDuplicates: true,
      });
    });

    it('should not start a transaction if all occurrences already exist', async () => {
      arrange();
      mockPrismaService.timeBlock.findMany.mockResolvedValue([
        { templateId: 'tpl-123', day: { date: utcDate(monday) } },
      ]);

      await service.materializeForDate('user-123', utcDate(monday));

      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('should recheck a concurrent occurrence and exclusion after locking days', async () => {
      const tx = arrange();
      tx.timeBlock.findMany.mockResolvedValue([
        { templateId: 'tpl-123', dayId: `day-${monday}`, order: 0 },
      ]);
      tx.materializationExclusion.findMany.mockResolvedValue([
        { templateId: 'tpl-123', date: utcDate('2024-01-17') },
      ]);

      await service.materializeForDateRange('user-123', utcDate(monday), utcDate(sunday));

      expect(tx.timeBlock.create).toHaveBeenCalledTimes(1);
      expect(tx.timeBlock.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ dayId: 'day-2024-01-19' }),
      });
    });

    it('should copy the locked template fields, notes and ordered todo titles', async () => {
      const tx = arrange();
      tx.timeBlockTemplate.findMany.mockResolvedValue([
        {
          ...mockTemplate,
          name: 'Meditation',
          startTime: '06:00',
          endTime: '06:30',
          color: '#FFD700',
          notes: [
            { content: 'Warm up', order: 0 },
            { content: 'Cool down', order: 1 },
          ],
          todoTitles: ['Prepare breakfast', 'Eat breakfast'],
        },
      ]);

      await service.materializeForDate('user-123', utcDate(monday));

      expect(tx.timeBlock.create).toHaveBeenCalledWith({
        data: {
          name: 'Meditation',
          startTime: '06:00',
          endTime: '06:30',
          color: '#FFD700',
          order: 2,
          dayId: `day-${monday}`,
          templateId: 'tpl-123',
          nextNoteOrder: 2,
        },
      });
      expect(tx.note.createMany).toHaveBeenCalledWith({
        data: [
          { content: 'Warm up', order: 0, timeBlockId: 'new-block' },
          { content: 'Cool down', order: 1, timeBlockId: 'new-block' },
        ],
      });
      expect(tx.todo.createMany).toHaveBeenCalledWith({
        data: [
          { title: 'Prepare breakfast', order: 0, userId: 'user-123', timeBlockId: 'new-block' },
          { title: 'Eat breakfast', order: 1, userId: 'user-123', timeBlockId: 'new-block' },
        ],
      });
    });

    it('should use available orders for multiple templates and skip empty child inserts', async () => {
      const tx = arrange([mockTemplate, { ...mockTemplate, id: 'tpl-2' }]);
      tx.timeBlock.findMany.mockResolvedValue([
        { templateId: null, dayId: `day-${monday}`, order: 9 },
      ]);

      await service.materializeForDate('user-123', utcDate(monday));

      expect(tx.day.update).toHaveBeenCalledWith({
        where: { id: `day-${monday}` },
        data: { nextTimeBlockOrder: 12 },
      });
      expect(tx.timeBlock.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ order: 10, templateId: 'tpl-123' }),
      });
      expect(tx.timeBlock.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ order: 11, templateId: 'tpl-2' }),
      });
      expect(tx.note.createMany).not.toHaveBeenCalled();
      expect(tx.todo.createMany).not.toHaveBeenCalled();
    });

    it.each([{ code: 'P2002' }, new Error('Database connection failed')])(
      'should propagate transaction errors %j',
      async (error) => {
        arrange();
        mockPrismaService.$transaction.mockRejectedValue(error);

        await expect(service.materializeForDate('user-123', utcDate(monday))).rejects.toBe(error);
      },
    );

    it('should request matching schedules when called for a single date', async () => {
      arrange([]);
      const date = utcDate(monday);

      await service.materializeForDate('user-123', date);

      expect(prisma.timeBlockTemplate.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            userId: 'user-123',
            isActive: true,
            AND: [
              { OR: [{ activeFrom: null }, { activeFrom: { lte: date } }] },
              { OR: [{ activeUntil: null }, { activeUntil: { gte: date } }] },
            ],
          },
        }),
      );
    });
  });
});
