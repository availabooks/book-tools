//  https://stackoverflow.com/questions/57979124/create-a-post-in-blogger-with-google-apps-script
// this project is part of the faa-data GCP project which gives it access to blogger api
// this project has successfully interacted with the blogger api


function test_code(){
 const posts = getBlogPostsForMonth("8667412933314807485",2000,2)
 for(const post of posts){
  console.log(post.title)
 }

 
}

function getPostList(blogId,pageToken, maxResults){
  let mr=maxResults
  if(!mr){mr=500}
  let postUrl = `https://www.googleapis.com/blogger/v3/blogs/${blogId}/posts?maxResults=${mr}`
  if(pageToken){postUrl=postUrl + "&pageToken=" + pageToken}
  let options = {
    method:"get",
    headers: { Authorization: "Bearer "+ ScriptApp.getOAuthToken()},
    muteHttpExceptions: true
  }
  return  JSON.parse(UrlFetchApp.fetch(postUrl, options).getContentText())
}

function getBlogPostsForMonth(blogId, yr, mo){
  // gets the posts for a blog during a given month. The browser can do this for public blogs, this
  // is needed for blogs that are only available to authors.  So Availabooks@gmail.com 
  // has to be an author (or admin) on the target blog

  let year=parseInt(yr)
  let month=parseInt(mo) - 1

  let startDay = 1
  let nextMonth= month+1
  let nextYear = year

  if (nextMonth > 11){
    nextMonth = 0
    nextYear = year + 1
  }

  const startDate = new Date(Date.UTC(year , month, 1,0,0,0)).toISOString()
  const endDate = new Date(Date.UTC(nextYear, nextMonth, 1,0,0,0)-1).toISOString()

  
  let options = {
      method:"get",
      headers: { Authorization: "Bearer "+ ScriptApp.getOAuthToken()},
      muteHttpExceptions: true
    }
  const pageSize = 3
  let nextPageClause=""
  let url = `https://www.googleapis.com/blogger/v3/blogs/${blogId}/posts?startDate=${startDate}&endDate=${endDate}&maxResults=${pageSize}`
  const posts=[]
  while(true){
    const response =  JSON.parse(UrlFetchApp.fetch(url + nextPageClause, options).getContentText())
    posts.push(...JSON.parse(JSON.stringify(response.items)))
    
    if(response.nextPageToken){
      nextPageClause = `&pageToken=${response.nextPageToken}`
    }else{
      break
    }
  }
  return posts
}






   



















function updateBlogPost(postData){

  let postUrl = `https://www.googleapis.com/blogger/v3/blogs/${postData.blogId}/posts/${postData.postId}`

  console.log(postData)
  delete postData.blogId
  delete postData.postId


  let options = {
    method:"patch",
    contentType:"application/json",
    headers: { Authorization: "Bearer "+ ScriptApp.getOAuthToken()},
    muteHttpExceptions: true,
    payload: JSON.stringify(postData)
  }

  response = UrlFetchApp.fetch(postUrl, options).getContentText();
  return response

}

function createBlogPost(postData){
  const blogId = postData.blogId
  let postUrl = `https://www.googleapis.com/blogger/v3/blogs/${blogId}/posts`
  let payload={
    published:postData.published || "2022-02-20T22:02:20-07:00",
    title:postData.postId || postData.title,
    content:postData.content
  }
  if(postData.labels){
     payload.labels=postData.labels
  }  
  console.log("payload",payload)

  let options = {
    method:"post",
    contentType:"application/json",
    headers: { Authorization: "Bearer "+ ScriptApp.getOAuthToken()},
    muteHttpExceptions: true,
    payload: JSON.stringify(payload)
  }
  let response = JSON.parse(UrlFetchApp.fetch(postUrl, options).getContentText())
  
  console.log(response)

  // now set the real title of the post
  if(postData.title){
    payload={
      title: postData.title,
      content:postData.content
    }
    
    postUrl += "/" + response.id

    console.log("------------postUrl------------",postUrl)
    console.log("------------payload------------",payload)
    options = {
      method:"patch",
      contentType:"application/json",
      headers: { Authorization: "Bearer "+ ScriptApp.getOAuthToken()},
      muteHttpExceptions: true,
      payload: JSON.stringify(payload)
    }

    response = UrlFetchApp.fetch(postUrl, options).getContentText();
  }
  return response
}

function getBlogInfo(blogId){
  const url = "https://www.googleapis.com/blogger/v3/blogs/"+blogId
  const options = {
    method:"get",
    headers: { Authorization: "Bearer "+ ScriptApp.getOAuthToken()},
    muteHttpExceptions: true
  }

  response = UrlFetchApp.fetch(url, options).getContentText();
  return response

}
function getPostInfo(blogId, postId){
  const url = "https://www.googleapis.com/blogger/v3/blogs/"+blogId + "/posts/" + postId
  const options = {
    method:"get",
    headers: { Authorization: "Bearer "+ ScriptApp.getOAuthToken()},
    muteHttpExceptions: true
  }

  response = UrlFetchApp.fetch(url, options).getContentText();
  return response

}
function getBlogPosts(blogId){
  const url = "https://www.googleapis.com/blogger/v3/blogs/"+blogId + "/posts?maxResults=500"
  const options = {
    method:"get",
    headers: { Authorization: "Bearer "+ ScriptApp.getOAuthToken()},
    muteHttpExceptions: true
  }

  response = UrlFetchApp.fetch(url, options).getContentText();
  return response

}

function getScheduledPosts(blogId){
  const url = "https://www.googleapis.com/blogger/v3/blogs/"+blogId + "/posts?status=SCHEDULED&maxResults=500"
  const options = {
    method:"get",
    headers: { Authorization: "Bearer "+ ScriptApp.getOAuthToken()},
    muteHttpExceptions: true
  }

  response = UrlFetchApp.fetch(url, options).getContentText();
  return response

}

function getBlogPostByPath(blogId, path){
  //https://www.googleapis.com/blogger/v3/blogs/2399953/posts/bypath?path=/2011/08/latest-updates-august-1st.html&key=YOUR-API-KEY
  const url = "https://www.googleapis.com/blogger/v3/blogs/"+blogId + "/posts/bypath?path=" + path
  const options = {
    method:"get",
    headers: { Authorization: "Bearer "+ ScriptApp.getOAuthToken()},
    muteHttpExceptions: true
  }

  response = UrlFetchApp.fetch(url, options).getContentText();
  return response

}