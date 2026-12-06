module.exports = function (migration) {
  const author = migration.createContentType("author", {
    name: "Author",
    description: "Writers.",
  });
  author.createField("name").name("Name").type("Symbol").required(true);
  author.createField("email").name("Email").type("Symbol");

  const post = migration
    .createContentType("blogPost")
    .name("Blog Post")
    .description("Editorial content.");
  post.createField("title").name("Title").type("Symbol").required(true);
  post
    .createField("status")
    .type("Symbol")
    .validations([{ in: ["draft", "published"] }]);
  post
    .createField("author")
    .type("Link")
    .linkType("Entry")
    .validations([{ linkContentType: ["author"] }]);
};
