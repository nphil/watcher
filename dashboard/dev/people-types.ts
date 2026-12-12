export interface PeopleAnswerOptions {
  fails: (what: string) => boolean;
  setting: (name: string) => string | null;
}
