import { defineField, defineType } from "sanity";

export const note = defineType({
  name: "note",
  title: "Note",
  type: "document",
  fields: [
    defineField({
      name: "body",
      type: "text",
      validation: (Rule) => Rule.required(),
    }),
  ],
});
