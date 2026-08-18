BLOG_ID="5282716772754579932" //availabook.blogspot.com

function availabooks_test(){
  const testNo=2
  switch(testNo){
    case 1:
      getPrivateBlogInfo("8667412933314807485")
      break
    case 2:
      console.log(getVersions("1_xeGTPyvvQIo5epMsmiWzTk-t9r_oel2sC3tQDUEzF4","8667412933314807485","2000","2"))
      break
    case 3:

      const content = DocumentApp.openById("1_xeGTPyvvQIo5epMsmiWzTk-t9r_oel2sC3tQDUEzF4").getBody().getText();
      console.log(content)

      break
  }

}

function authorize(fileId){
  // returns the contents of the auth file or an error if the file does note exist or is malformed
  // read the file
  let fileText;
  try{
    fileText = DocumentApp.openById(fileId).getBody().getText()
  }catch(e){
    console.log("e",e)
    return{status:"error", message:"unauthorized"}  
  }

  // parse file contents
  let data;
  try{
    return JSON.parse(fileText)
  }catch(e){
    return{status:"error", message:"data malformed"}  
  }

}


function getPrivateBlogInfo(blogId){
  const response = UrlFetchApp.fetch(`https://www.blogger.com/feeds/${blogId}/posts/default`);
  console.log(response.getContentText());
}






function makeOnePost(){
makePost("1970","01","01",10
 )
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
      blogId: BLOG_ID
    }
    console.log (postData)
    let postResponse = createBlogPost(postData)
    console.log(postResponse)


}

function update_book_system(contents){
  // update the JS on a book project
  return contents


}