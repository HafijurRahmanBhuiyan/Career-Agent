export interface GithubRepoItem {
  id: string;
  fullName: string;
  name: string;
  description: string | null;
  htmlUrl: string;
  language: string | null;
  stars: number;
  forks: number;
  topics: string[];
  isFork: boolean;
  isArchived: boolean;
  pushedAt: string | null;
  selected: boolean;
}
