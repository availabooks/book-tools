
function myTester(){
  const run=2
  switch(run){
    case 1:
      show_cached_http_request("gamma")
      break
    case 2:
      replayHttpRequest("gamma")
      break
  }
}


function doPost2(e) {
   return ContentService.createTextOutput("Hello World.");
}




function doPost(e) {
  const rawContents = e.postData.contents
  const contents = JSON.parse(rawContents)

  let mode = contents.mode

  let response=null

  if(contents.debug){
    logRequest(e, contents.debug)
  }

  if(mode==="publish"){
    delete contents.mode
    response = updateBlogPost(contents)

  }else if(mode==="make-post"){
    delete contents.mode
    response = createBlogPost(contents)
  }else if(mode==="echo"){
    //echo back the data object passed in.  Debugging only
    response=e
  }else{
    response={error:"Mode not recognized",mode, contents}
  }
  console.log("response", response)
  if(typeof response === "string"){
    return ContentService.createTextOutput(response)
  }else{
    return ContentService.createTextOutput(JSON.stringify(response))
  }
}






function doGet(e, isReplay=false) {

  if(e.parameter.debug){
    logRequest(e, e.parameter.debug)
  }

  // authorize if an auth parameter is sent
  let authData;
  if(e.parameter.token){
    authData = authorize(e.parameter.token)
    if(authData.status){// there was an error
      return authData
    }
  }

  //if we made it here, the request is either authorized or not authorization is required

  mode = e.parameter.mode
  let response=null

  if(mode==="source"){
    let versions
    if(!authData){
      response = '{"status":"error", "message":"unauthorized"}'
    }else{
      try{
        versions = authData.source[e.parameter.blogid][e.parameter.year][parseInt(e.parameter.month)].versions

        // we have the version data, now get the text of the sourece blog

        const posts = getBlogPostsForMonth(e.parameter.blogid,e.parameter.year,e.parameter.month)
        if (Array.isArray(posts)){
          response =  JSON.stringify({status:"success", posts, versions})
        }else{
          response =  JSON.stringify({status:"error", message:JSON.stringify(posts)})
        }    

      }catch(e){
        response = '{"status":"error", "message":"bad request"}'
      }
    }

  }else if(mode==="declaration250"){
    //echo back the data object passed in.  Debugging only
    response=JSON.stringify(makeDeclarationEntry(e.parameter.n),null,e)
  }else if(mode==="echo"){
    //echo back the data object passed in.  Debugging only
    response=JSON.stringify(e)
  }
  console.log(response)
  return ContentService.createTextOutput(response).setMimeType(ContentService.MimeType.PLAIN_TEXT); 
}


function asdf_tester(){
console.log(blogPostExport())
}

function blogPostExport(){  // This is the function that responds to the web call
      // const image_posts= makeImagePosts()
      // const artist_posts= makeArtistPosts()
      // const allData = image_posts.concat(artist_posts)

      const allData= makeImagePosts()

      return allData
}

function updatePost(contents){

  const payload={
    postId: contents.post,
    title: contents.title,
    content: contents.content,
    blogId: contents.blog
  }

  const response = updateBlogPost(payload)
  return response
}

function createPost(contents){

  let postUrl = `https://www.googleapis.com/blogger/v3/blogs/${contents.blog}/posts`
  let payload={
    published:contents.published || "2022-02-20T22:02:20-07:00",
    title:contents.title,
    content:contents.content
  }

  console.log("payload",payload)
  
  let options = {
    method:"post",
    contentType:"application/json",
    headers: { Authorization: "Bearer "+ ScriptApp.getOAuthToken()},
    muteHttpExceptions: true,
    payload: JSON.stringify(payload)
  }
  return UrlFetchApp.fetch(postUrl, options).getContentText()
}


// ##############################################################################
// ################### Code for caching requests to play back ###################
// ##############################################################################

function logRequest(data, cacheName){
  console.log("data",typeof data, data)
  let valueToLog = data
  if(typeof valueToLog !== "string"){
    valueToLog = JSON.stringify(valueToLog)
  }
  console.log("valueToLog",typeof valueToLog, valueToLog)
  put_cache("http-request" + cacheName,  valueToLog)
}

// function chunkString(str, length) {
//   // returns an array where string has been cut into stubstting of length length
//   return str.match(new RegExp('.{1,' + length + '}', 'g'));
// }

function replayHttpRequest(cacheName){
  // replays the most recent HTTP request that was cached with the given cacheName
  // this is for debugging so if you make an http request that has an error,  you can replay it from 
  // the google apps script editor so you can debug it

  let data=get_cache("http-request" + cacheName)
  data=JSON.parse(data)
  if(data.postData){
    doPost(data)
  }else{
    doGet(data)
  }

}


function put_cache(key,value){
  // splits a large key into many smaller ones.  reconstitute with get_cache
  console.log("value",typeof value, value)
  var cache = CacheService.getScriptCache();
  const array=chunkString(value,99000)
  cache.put(key + "-length",array.length.toString());

  for(let x=0;x<array.length;x++){
    cache.put(key + "-" + x, array[x]);
  }

  function chunkString(str, length) {
    return str.match(new RegExp('.{1,' + length + '}', 'g'));
  }
  
}

function get_cache(key){
  // returns the original value of a compound key (one the has been split because it is too big to fit in one cache entry: 100K limit)

  var cache = CacheService.getScriptCache();

  const keyLength = parseInt(cache.get(key+"-length"))
  const array=[]
  for(let x=0;x<keyLength;x++){
    array.push(cache.get(key+"-"+x))
  }
  return array.join("")

}

function show_cached_http_request(cacheName){
  console.log("at show_cached_http_request")
  console.log("Cached Request (" + cacheName + ")",JSON.parse(get_cache("http-request" + cacheName)))

}
