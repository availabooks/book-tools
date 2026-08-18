const BLOG_ID="5715592686088998362"

function makeDeclarationEntry(x = 43) {
  return makePost("2026", "06", "15", x.toString().padStart(3, '0'))
}

function makePost(y,m,d,x) {
  console.log(y,m,d,x)

  // d is a 2 digit string representing the day  
  // m is a 2 digit string representing the month
  // y is a 4 digit string representing the year
  // x is the chapter number

    const postData = { 

      postId: x.toString(),
      published:`${y}-${m}-${d}T12:01:00-07:00`,
      content: "ready for content",
      blogId: BLOG_ID,
      labels:[x.toString(),"print"]

    }
    console.log (postData)
    let postResponse = createBlogPost(postData)
    //console.log(postResponse)
    return postResponse

}
