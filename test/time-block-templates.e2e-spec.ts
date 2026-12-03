import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard } from '@nestjs/throttler';
import * as request from 'supertest';
import { AppModule } from 'src/app.module';
import { PrismaService } from 'src/prisma/prisma.service';

describe('Recurring time block tasks (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let owner: { id: string; token: string };
  let otherUser: { id: string; token: string };

  const email = 'recurring-tasks-owner@example.com';
  const otherEmail = 'recurring-tasks-other@example.com';
  const breakfast = {
    name: 'Breakfast',
    startTime: '07:00',
    endTime: '07:30',
    daysOfWeek: [1, 2, 3, 4, 5, 6, 7],
  };
  const titles = ['Prepare breakfast', 'Eat breakfast', 'Brush teeth'];
  const path = '/time-block-templates';

  async function register(emailAddress: string) {
    const password = 'password123';
    await request(app.getHttpServer())
      .post('/auth/register')
      .send({ email: emailAddress, password, name: 'Recurring tasks test' })
      .expect(201);
    const { body } = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: emailAddress, password })
      .expect(201);
    return { id: body.user.id as string, token: body.accessToken as string };
  }

  function api(method: 'get' | 'post' | 'patch' | 'delete', url: string, token = owner.token) {
    return request(app.getHttpServer())[method](url).set('Authorization', `Bearer ${token}`);
  }

  function getDay(date: string) {
    return api('get', `/days/date/${date}`).expect(200);
  }

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideGuard(ThrottlerGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = module.createNestApplication({ logger: false });
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
    );
    await app.listen(0, '127.0.0.1');
    prisma = app.get(PrismaService);
    await prisma.user.deleteMany({ where: { email: { in: [email, otherEmail] } } });
    owner = await register(email);
    otherUser = await register(otherEmail);
  });

  afterEach(async () => {
    await prisma.day.deleteMany({ where: { userId: owner.id } });
    await prisma.timeBlockTemplate.deleteMany({ where: { userId: owner.id } });
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { email: { in: [email, otherEmail] } } });
    await app.close();
  });

  it('creates the checklist and honors the inclusive civil start, weekdays and end in a month range', async () => {
    const { body: template } = await api('post', path)
      .send({
        ...breakfast,
        daysOfWeek: [1, 3, 5],
        activeFrom: '2024-01-17',
        todoTitles: ['  Prepare breakfast ', ...titles.slice(1)],
        notes: [{ content: 'Existing note pattern', order: 0 }],
      })
      .expect(201);
    expect(template).toMatchObject({ todoTitles: titles, activeFrom: '2024-01-17T00:00:00.000Z' });
    await api('get', `${path}/${template.id}`)
      .expect(200)
      .expect(({ body }) => {
        expect(body.todoTitles).toEqual(titles);
      });
    await api('get', `${path}/${template.id}`, otherUser.token).expect(404);

    await prisma.timeBlockTemplate.update({
      where: { id: template.id },
      data: { activeUntil: new Date('2024-01-22T00:00:00.000Z') },
    });
    await api('post', path)
      .send({ ...breakfast, name: 'Weekend', daysOfWeek: [6], activeFrom: '2024-01-20' })
      .expect(201);

    const query = { startDate: '2024-01-01', endDate: '2024-01-31' };
    const { body: days } = await api('get', '/days').query(query).expect(200);
    expect(days.map(({ date }) => date.slice(0, 10))).toEqual([
      '2024-01-17',
      '2024-01-19',
      '2024-01-20',
      '2024-01-22',
      '2024-01-27',
    ]);
    for (const index of [0, 1, 3]) {
      const [block] = days[index].timeBlocks;
      expect(block.todos).toEqual(
        titles.map((title, order) =>
          expect.objectContaining({
            title,
            order,
            isCompleted: false,
            deadline: null,
            userId: owner.id,
            dayId: null,
            timeBlockId: block.id,
          }),
        ),
      );
    }

    await api('get', '/days')
      .query(query)
      .expect(200)
      .expect(({ body }) => expect(body).toEqual(days));
    await api('post', '/notes')
      .send({ timeBlockId: days[0].timeBlocks[0].id, content: 'Occurrence note' })
      .expect(201)
      .expect(({ body }) => expect(body.order).toBe(1));
  });

  it('rejects malformed titles and civil dates at the HTTP boundary', async () => {
    const invalidInputs = [
      { todoTitles: titles },
      { todoTitles: titles, activeFrom: '2024-02-30' },
      { todoTitles: titles, activeFrom: '2024-01-01T00:00:00Z' },
      { todoTitles: titles, activeFrom: null },
      ...[null, 'Task', [3], ['   '], ['a'.repeat(201)], Array(21).fill('Task')].map(
        (todoTitles) => ({ todoTitles, activeFrom: '2024-01-01' }),
      ),
    ];
    for (const body of invalidInputs) {
      await api('post', path)
        .send({ ...breakfast, ...body })
        .expect(400);
    }
  });

  it('edits an existing series while keeping the already-generated checklist and progress', async () => {
    const { body: template } = await api('post', path).send(breakfast).expect(201);
    expect(template).toMatchObject({ todoTitles: [], activeFrom: null });
    const templatePath = `${path}/${template.id}`;
    const firstDate = '2099-01-15';
    const secondDate = '2099-01-16';

    await api('patch', templatePath, otherUser.token).send({ todoTitles: titles }).expect(404);
    await api('patch', templatePath)
      .send({ todoTitles: [' '] })
      .expect(400);
    await api('patch', templatePath)
      .send({ todoTitles: titles })
      .expect(200)
      .expect(({ body }) => {
        expect(body).toMatchObject({ todoTitles: titles, activeFrom: null });
      });

    const { body: firstDay } = await getDay(firstDate);
    const firstBlock = firstDay.timeBlocks[0];
    await api('patch', `/todos/${firstBlock.todos[0].id}`).send({ isCompleted: true }).expect(200);
    const { body: manual } = await api('post', '/todos')
      .send({
        timeBlockId: firstBlock.id,
        title: 'Buy milk',
      })
      .expect(201);
    const editedTitles = ['Make breakfast', 'Serve coffee', 'Brush teeth'];
    await api('patch', templatePath).send({ todoTitles: editedTitles }).expect(200);
    await api('patch', templatePath)
      .send({ name: 'New name' })
      .expect(200)
      .expect(({ body }) => {
        expect(body.todoTitles).toEqual(editedTitles);
      });

    const { body: firstDayAfter } = await getDay(firstDate);
    expect(firstDayAfter.timeBlocks[0].todos).toEqual([
      expect.objectContaining({ id: firstBlock.todos[0].id, title: titles[0], isCompleted: true }),
      ...firstBlock.todos.slice(1),
      expect.objectContaining({ id: manual.id, title: 'Buy milk' }),
    ]);
    const { body: secondDay } = await getDay(secondDate);
    expect(secondDay.timeBlocks[0].todos).toEqual(
      editedTitles.map((title) =>
        expect.objectContaining({
          title,
          isCompleted: false,
        }),
      ),
    );

    await api('patch', templatePath)
      .send({ todoTitles: [] })
      .expect(200)
      .expect(({ body }) => {
        expect(body.todoTitles).toEqual([]);
      });
    await getDay('2099-01-17').expect(({ body }) => expect(body.timeBlocks[0].todos).toEqual([]));
  });

  it.each([false, true])(
    'generates once across concurrent date, range and dashboard requests when a Day exists: %s',
    async (withDay) => {
      const date = '2024-01-15';
      if (withDay) {
        const { body: day } = await api('post', '/days').send({ date }).expect(201);
        await api('post', '/time-blocks')
          .send({ ...breakfast, daysOfWeek: undefined, dayId: day.id, order: 0 })
          .expect(201);
      }
      const { body: template } = await api('post', path)
        .send({ ...breakfast, todoTitles: titles, activeFrom: date })
        .expect(201);

      const [{ body: day }, { body: range }, { body: dashboard }] = await Promise.all([
        getDay(date),
        api('get', '/days').query({ startDate: date, endDate: '2024-01-17' }).expect(200),
        api('get', '/dashboard').query({ date }).expect(200),
      ]);
      const blocks = day.timeBlocks.filter(({ templateId }) => templateId === template.id);
      expect(blocks).toHaveLength(1);
      expect(range).toHaveLength(3);
      expect(
        range.every(
          ({ timeBlocks }) =>
            timeBlocks.filter(({ templateId }) => templateId === template.id).length === 1,
        ),
      ).toBe(true);
      expect(dashboard.todayDetail.timeBlocks.filter(({ id }) => id === blocks[0].id)).toHaveLength(
        1,
      );
      expect(await prisma.timeBlock.count({ where: { templateId: template.id } })).toBe(3);
      expect(await prisma.todo.count({ where: { timeBlock: { templateId: template.id } } })).toBe(
        9,
      );
    },
  );

  it('serializes explicit order creation against an in-progress range', async () => {
    const startDate = '2024-01-15';
    const endDate = '2024-01-16';
    const { body: day } = await api('post', '/days').send({ date: endDate }).expect(201);
    const { body: template } = await api('post', path)
      .send({ ...breakfast, todoTitles: titles, activeFrom: startDate })
      .expect(201);

    // The first occurrence's todo insert pauses the range while it holds both day locks.
    let ready!: () => void;
    let release!: () => void;
    const tableLocked = new Promise<void>((resolve) => {
      ready = resolve;
    });
    const canWriteTodos = new Promise<void>((resolve) => {
      release = resolve;
    });
    const lock = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`LOCK TABLE "Todo" IN SHARE MODE`;
      ready();
      await canWriteTodos;
    });

    async function waitForLock(statement: string, settled = () => false) {
      const deadline = Date.now() + 2_000;
      while (Date.now() < deadline) {
        if (settled()) return true;
        const [row] = await prisma.$queryRaw<{ waiting: boolean }[]>`
          SELECT EXISTS (
            SELECT FROM pg_stat_activity
            WHERE pid <> pg_backend_pid() AND wait_event_type = 'Lock' AND query LIKE ${statement}
          ) AS waiting
        `;
        if (row.waiting) return true;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      return false;
    }

    let rangeRequest: Promise<request.Response>;
    let manualRequest: Promise<request.Response>;
    try {
      await Promise.race([tableLocked, lock]);
      rangeRequest = api('get', '/days')
        .query({ startDate, endDate })
        .then((result) => result);
      expect(await waitForLock('%INSERT INTO%"Todo"%')).toBe(true);

      let manualFinished = false;
      manualRequest = api('post', '/time-blocks')
        .send({
          name: 'Manual block',
          startTime: '09:00',
          endTime: '10:00',
          dayId: day.id,
          order: 0,
        })
        .then((result) => {
          manualFinished = true;
          return result;
        });
      expect(await waitForLock('%FROM "Day"%FOR NO KEY UPDATE%', () => manualFinished)).toBe(true);
    } finally {
      release();
      await Promise.allSettled([lock, rangeRequest, manualRequest]);
    }

    const [range, manual] = await Promise.all([rangeRequest, manualRequest]);
    expect(range.status).toBe(200);
    expect(manual.status).toBe(400);
    expect(manual.body.message).toBe('A time block with order 0 already exists for this day');
    expect(
      range.body.map(({ timeBlocks }) => timeBlocks.map(({ templateId }) => templateId)),
    ).toEqual([[template.id], [template.id]]);
  });

  it('generates on dashboard first and counts only the current day copies', async () => {
    const date = '2024-01-15';
    await api('post', path)
      .send({ ...breakfast, todoTitles: titles, activeFrom: date })
      .expect(201);
    const { body: dashboard } = await api('get', '/dashboard').query({ date }).expect(200);
    const [block] = dashboard.todayDetail.timeBlocks;
    expect(dashboard.today).toMatchObject({ totalTodos: 3, completedTodos: 0, totalTimeBlocks: 1 });
    expect(block.todos.map(({ title }) => title)).toEqual(titles);
    await api('patch', `/todos/${block.todos[0].id}`).send({ isCompleted: true }).expect(200);
    await api('get', '/todos')
      .query({ inbox: 'true' })
      .expect(200)
      .expect(({ body }) => expect(body).toEqual([]));
    await api('get', '/dashboard')
      .query({ date })
      .expect(200)
      .expect(({ body }) => {
        expect(body.today).toMatchObject({
          totalTodos: 3,
          completedTodos: 1,
          completedTimeBlocks: 0,
        });
      });
    await getDay('2024-01-16').expect(({ body }) => {
      expect(body.timeBlocks[0].todos[0]).toMatchObject({ title: titles[0], isCompleted: false });
      expect(body.timeBlocks[0].todos[0].id).not.toBe(block.todos[0].id);
    });
  });

  it('respects an occurrence deletion and series deactivation during overlapping reads', async () => {
    const date = '2099-01-15';
    const { body: template } = await api('post', path)
      .send({ ...breakfast, todoTitles: titles, activeFrom: date })
      .expect(201);
    const { body: day } = await getDay(date);
    await Promise.all([
      api('delete', `/time-blocks/${day.timeBlocks[0].id}`).expect(204),
      api('get', '/days').query({ startDate: date, endDate: '2099-01-16' }).expect(200),
    ]);
    await getDay(date).expect(({ body }) => expect(body.timeBlocks).toEqual([]));
    await Promise.all([
      api('patch', `${path}/${template.id}/deactivate`)
        .send({ deleteFutureOccurrences: true })
        .expect(200),
      api('get', '/days').query({ startDate: date, endDate: '2099-01-17' }).expect(200),
    ]);
    expect(await prisma.timeBlock.count({ where: { templateId: template.id } })).toBe(0);
    expect(await prisma.todo.count({ where: { userId: owner.id } })).toBe(0);
  });

  it('rolls back the day and blocks if a checklist insert fails', async () => {
    const date = '2024-01-15';
    await api('post', path)
      .send({ ...breakfast, activeFrom: date, todoTitles: ['Reject this copy'] })
      .expect(201);
    await prisma.$executeRaw`ALTER TABLE "Todo" ADD CONSTRAINT "reject_recurring_test_copy" CHECK ("title" <> 'Reject this copy')`;
    try {
      await api('get', `/days/date/${date}`).expect(500);
      expect(await prisma.day.count({ where: { userId: owner.id } })).toBe(0);
      expect(await prisma.todo.count({ where: { userId: owner.id } })).toBe(0);
    } finally {
      await prisma.$executeRaw`ALTER TABLE "Todo" DROP CONSTRAINT "reject_recurring_test_copy"`;
    }
    await getDay(date).expect(({ body }) => expect(body.timeBlocks[0].todos).toHaveLength(1));
  });
});
