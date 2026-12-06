import { groq } from "next-sanity";

export const publishedPosts = groq`
  *[_type == "post" && status == "published"] {
    title,
    "author": author->name,
    email
  }
`;
