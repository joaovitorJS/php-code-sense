<?php

namespace App\Http\Controllers;

use App\Models\Post;

class PostController
{
    public function show(int $id)
    {
        return Post::find($id);
    }

    public function findAndReturn(int $id)
    {
        $post = Post::find($id);
        $post->publish();
        return $post;
    }
}
