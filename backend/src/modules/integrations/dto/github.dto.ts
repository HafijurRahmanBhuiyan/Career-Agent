import { ArrayMaxSize, ArrayUnique, IsArray, IsString, Matches, MaxLength } from 'class-validator';

export class GithubSelectionDto {
  @IsArray()
  @ArrayMaxSize(10)
  @ArrayUnique()
  @IsString({ each: true })
  @MaxLength(20, { each: true })
  @Matches(/^\d{1,20}$/, { each: true })
  repoIds!: string[];
}
