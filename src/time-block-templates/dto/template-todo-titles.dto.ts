import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsNotEmpty,
  IsString,
  MaxLength,
  ValidateIf,
} from 'class-validator';

const MAX_TEMPLATE_TODOS = 20;
const MAX_TEMPLATE_TODO_TITLE_LENGTH = 200;

export class TemplateTodoTitlesDto {
  @ValidateIf((_dto, value) => value !== undefined)
  @Transform(({ value }: { value: unknown }) =>
    Array.isArray(value)
      ? value.map((title: unknown) => (typeof title === 'string' ? title.trim() : title))
      : value,
  )
  @IsArray()
  @ArrayMaxSize(MAX_TEMPLATE_TODOS)
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  @MaxLength(MAX_TEMPLATE_TODO_TITLE_LENGTH, { each: true })
  todoTitles?: string[];
}
